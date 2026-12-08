#!/usr/bin/env python3
"""
score_dataset.py

Applies the trained model to the whole HDFS dataset and publishes the scored
serving copy plus the analytics aggregates the dashboard reads.

    HDFS Parquet --PySpark--> pandas --model.joblib--> probability
        -> analytics/rows      (serving copy, one row per transformer)
        -> analytics/{summary,risk,location,factors,top_risk}

This replaced the formula-based Analytical Risk Score. The risk shown in the
dashboard is now the model's predicted probability for the historical
"burned during 2020" label, expressed on a 0-100 scale.

IN-SAMPLE WARNING, CARRIED IN THE DATA
    Most of these rows were in the model's training split, so the probability
    shown for them is an in-sample fit, not an out-of-sample prediction. Each
    row is tagged with `in_training_split` so the UI can say which is which,
    and headline model quality is always quoted from the held-out test metrics
    in metrics.json - never recomputed from this file.

Run via spark-submit; see backend/src/services/mlService.ts for the invocation.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import joblib
import numpy as np
import pandas as pd
from pyspark.sql import functions as F

from data_loader import TrainingDataError, build_spark, read_parquet, resolve_source
from feature_schema import TARGET, categorical_features, numeric_features

# Risk bands over the model probability, as percentages.
# These are NOT the old formula's bands. They were chosen from the observed
# probability distribution so each band is populated and operationally
# meaningful; the thresholds and the resulting counts are reported by the job.
DEFAULT_BANDS = {"low": 20.0, "medium": 45.0, "high": 70.0}


# Impact weights. These quantify CONSEQUENCE - how bad a failure would be -
# and are deliberately NOT a failure prediction. The removed Analytical Risk
# Score blended a predicted likelihood into its number; this does not. EENS
# dominates because it is the most direct measure of what customers lose.
IMPACT_WEIGHTS = {"eens": 0.50, "users": 0.30, "power": 0.20}
IMPACT_PERCENTILE_CAP = 0.99


def compute_impact(frame: pd.DataFrame) -> np.ndarray:
    """
    Consequence index in 0-1 from EENS, users served and nameplate power.

    Each input is log1p-scaled then min-max normalised against the fleet with a
    p99 cap, because all three are heavily right-skewed (EENS spans 81 to
    54,000 kWh with a median near 400) and a handful of outliers would
    otherwise flatten everyone else onto zero.

    This is an observable property of what sits downstream of the transformer,
    not an estimate of whether it will fail.
    """
    total = 0.0
    weight_sum = 0.0
    for column, weight in IMPACT_WEIGHTS.items():
        if column not in frame.columns:
            continue
        values = pd.to_numeric(frame[column], errors="coerce").fillna(0.0).clip(lower=0.0)
        logged = np.log1p(values)
        lo = float(logged.min())
        hi = float(np.quantile(logged, IMPACT_PERCENTILE_CAP))
        if hi <= lo:
            # Degenerate column (all one value): contribute nothing rather than
            # a spurious constant.
            normalised = np.zeros(len(frame))
        else:
            normalised = np.clip((logged - lo) / (hi - lo), 0.0, 1.0)
        total = total + weight * normalised
        weight_sum += weight
    if weight_sum == 0:
        return np.zeros(len(frame))
    return np.asarray(total / weight_sum, dtype=float)


def emit(message: str) -> None:
    print(f"[SCORE] {message}", flush=True)


def result(payload: dict) -> None:
    print(f"SCORE_RESULT {json.dumps(payload)}", flush=True)


def row_fingerprint(frame: pd.DataFrame, columns: list[str]) -> pd.Series:
    """
    Stable hash of a row's feature values.

    Used only to flag which rows the model was fitted on, so the dashboard can
    distinguish in-sample fit from out-of-sample prediction.
    """
    joined = frame[columns].astype(str).agg("\u0001".join, axis=1)
    return joined.map(lambda s: hashlib.sha1(s.encode("utf-8")).hexdigest()[:16])


def band(probability_pct: float, bands: dict[str, float]) -> str:
    if probability_pct <= bands["low"]:
        return "LOW"
    if probability_pct <= bands["medium"]:
        return "MEDIUM"
    if probability_pct <= bands["high"]:
        return "HIGH"
    return "CRITICAL"


def main() -> int:
    parser = argparse.ArgumentParser(description="Score the HDFS dataset with the trained model")
    parser.add_argument("--source", help="HDFS Parquet path (defaults as in training)")
    parser.add_argument("--models-dir", required=True)
    parser.add_argument("--version", help="model version; defaults to SELECTED")
    parser.add_argument("--analytics-path", required=True)
    parser.add_argument("--band-low", type=float, default=DEFAULT_BANDS["low"])
    parser.add_argument("--band-medium", type=float, default=DEFAULT_BANDS["medium"])
    parser.add_argument("--band-high", type=float, default=DEFAULT_BANDS["high"])
    parser.add_argument(
        "--report-distribution", action="store_true",
        help="print the probability distribution and exit without writing",
    )
    args = parser.parse_args()

    bands = {"low": args.band_low, "medium": args.band_medium, "high": args.band_high}
    spark = build_spark("transformer-ml-score")
    spark.sparkContext.setLogLevel("WARN")

    try:
        models_dir = Path(args.models_dir)
        version = args.version
        if not version:
            pointer = models_dir / "SELECTED"
            if not pointer.exists():
                raise TrainingDataError(
                    "No trained model is selected, so the dataset cannot be scored. "
                    "Train one first (POST /api/ml/train)."
                )
            version = pointer.read_text(encoding="utf-8").strip()

        model_file = models_dir / version / "model.joblib"
        if not model_file.exists():
            raise TrainingDataError(f"Model artifact missing: {model_file}")

        schema_file = models_dir / version / "feature_schema.json"
        schema = json.loads(schema_file.read_text(encoding="utf-8"))
        features = [f["name"] for f in schema["features"]]
        include_km = bool(schema.get("include_km_lt_override", False))

        metadata_file = models_dir / version / "model_metadata.json"
        metadata = json.loads(metadata_file.read_text(encoding="utf-8"))
        split_seed = metadata.get("split", {}).get("seed")

        source = resolve_source(args.source)
        emit(f"scoring source: {source}")
        emit(f"model: {version} ({metadata.get('model_type')})")

        df = read_parquet(spark, source)
        total = df.count()
        emit(f"{total} rows to score")

        keep = [c for c in (
            "ingestion_id", "ingestion_date", "source_row", TARGET, *features,
            "network_length_km", "km_lt_suspect", "air_network",
        ) if c in df.columns]
        pdf = df.select(*dict.fromkeys(keep)).toPandas()

        for column in numeric_features(include_km):
            pdf[column] = pd.to_numeric(pdf[column], errors="coerce").astype(float)
        for column in categorical_features(include_km):
            pdf[column] = pdf[column].astype(str)

        model = joblib.load(model_file)
        proba = model.predict_proba(pdf[features])[:, 1]
        emit(f"scored {len(proba)} rows")

        pdf["ml_probability"] = proba
        # Likelihood (model) x Impact (consequence) is the classic risk matrix.
        # The axes come from different places on purpose: one is predicted, the
        # other is measured.
        pdf["impact_score"] = compute_impact(pdf)
        pdf["ml_risk_score"] = proba * 100.0
        pdf["ml_risk_level"] = [band(p * 100.0, bands) for p in proba]
        pdf["ml_model_version"] = version
        pdf["scored_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")

        # Which rows the model actually saw during fitting. Recomputed with the
        # same seed and stratification as training, so the flag is accurate
        # rather than assumed.
        try:
            from sklearn.model_selection import train_test_split

            deduped = pdf.drop_duplicates(subset=[*features, TARGET])
            idx_train, _ = train_test_split(
                deduped.index.to_numpy(),
                test_size=metadata.get("split", {}).get("test_size", 0.25),
                random_state=split_seed,
                stratify=deduped[TARGET].to_numpy(),
            )
            train_keys = set(row_fingerprint(deduped.loc[idx_train], features))
            pdf["in_training_split"] = row_fingerprint(pdf, features).isin(train_keys)
            emit(f"{int(pdf['in_training_split'].sum())} rows were in the training split "
                 "(their score is an in-sample fit)")
        except Exception as exc:  # noqa: BLE001 - flagging is best-effort
            emit(f"could not reconstruct the training split ({exc}); flag set to null")
            pdf["in_training_split"] = None

        described = pd.Series(proba * 100.0).describe(
            percentiles=[0.5, 0.75, 0.9, 0.95, 0.99]
        )
        emit("probability distribution (0-100): " + ", ".join(
            f"{k}={v:.2f}" for k, v in described.items()
        ))
        counts = pd.Series(pdf["ml_risk_level"]).value_counts().to_dict()
        emit(f"risk bands {bands} -> {counts}")

        if args.report_distribution:
            result({"ok": True, "distribution": {k: float(v) for k, v in described.items()},
                    "bands": bands, "counts": {k: int(v) for k, v in counts.items()}})
            return 0

        # ------------------------------------------------------- publish ---
        scored = spark.createDataFrame(pdf)
        scored.coalesce(1).write.mode("overwrite").json(f"{args.analytics_path}/rows")
        emit(f"serving dataset written to {args.analytics_path}/rows")

        write_aggregates(scored, args.analytics_path, bands)

        result({
            "ok": True,
            "model_version": version,
            "rows_scored": int(len(pdf)),
            "bands": bands,
            "level_counts": {k: int(v) for k, v in counts.items()},
            "analytics_path": args.analytics_path,
        })
        return 0

    except TrainingDataError as exc:
        emit(f"ERROR: {exc}")
        result({"ok": False, "error": str(exc), "kind": "data"})
        return 2
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        result({"ok": False, "error": f"{type(exc).__name__}: {exc}", "kind": "runtime"})
        return 1
    finally:
        try:
            spark.stop()
        except Exception:  # noqa: BLE001
            pass


def write_aggregates(df, analytics_path: str, bands: dict[str, float]) -> None:
    """The dashboard aggregates, now computed over the ML score."""
    total = df.count()
    burned = F.coalesce(F.col(TARGET), F.lit(0))

    summary = df.agg(
        F.lit(total).alias("total_transformers"),
        F.avg("power").alias("avg_power"),
        F.expr("percentile_approx(power, 0.5)").alias("median_power"),
        F.sum("users").alias("total_users"),
        F.avg("users").alias("avg_users"),
        F.sum("eens").alias("total_eens"),
        F.avg("eens").alias("avg_eens"),
        F.expr("percentile_approx(eens, 0.5)").alias("median_eens"),
        F.avg("burning_rate").alias("avg_burning_rate"),
        F.sum(F.when(F.col("burning_rate") == 0, 1).otherwise(0)).alias("zero_burning_rate"),
        F.sum(burned).alias("burned_count"),
        F.avg("ml_risk_score").alias("avg_risk_score"),
        F.expr("percentile_approx(ml_risk_score, 0.5)").alias("median_risk_score"),
        F.expr("percentile_approx(ml_risk_score, 0.9)").alias("p90_risk_score"),
        F.sum(F.when(F.col("ml_risk_level").isin("HIGH", "CRITICAL"), 1).otherwise(0)).alias("high_risk_count"),
        F.sum(F.when(F.col("ml_risk_level") == "CRITICAL", 1).otherwise(0)).alias("critical_count"),
    )
    summary.coalesce(1).write.mode("overwrite").json(f"{analytics_path}/summary")

    risk = (
        df.groupBy(F.col("ml_risk_level").alias("risk_level"))
        .agg(F.count("*").alias("count"), F.sum(burned).alias("burned_count"))
        .withColumn("pct", F.col("count") / F.lit(max(total, 1)) * 100)
        .withColumn("burned_rate_pct", F.col("burned_count") / F.col("count") * 100)
    )
    risk.coalesce(1).write.mode("overwrite").json(f"{analytics_path}/risk")

    for dimension in ("location", "client_type", "installation_type"):
        (
            df.groupBy(dimension)
            .agg(
                F.count("*").alias("count"),
                F.sum(burned).alias("burned_count"),
                F.avg("ml_risk_score").alias("avg_risk_score"),
                F.avg("power").alias("avg_power"),
                F.sum("users").alias("total_users"),
                F.sum("eens").alias("total_eens"),
                F.sum(F.when(F.col("ml_risk_level").isin("HIGH", "CRITICAL"), 1).otherwise(0)).alias("high_risk_count"),
                F.sum(F.when(F.col("ml_risk_level") == "CRITICAL", 1).otherwise(0)).alias("critical_count"),
            )
            .withColumn("burned_rate_pct", F.col("burned_count") / F.col("count") * 100)
            .coalesce(1).write.mode("overwrite").json(f"{analytics_path}/location/{dimension}")
        )

    rows = []
    for column in ("burning_rate", "criticality", "maximum_discharge_density",
                   "average_discharge_density", "self_protection", "power",
                   "users", "eens", "location"):
        if column not in df.columns:
            continue
        try:
            r_burned = df.stat.corr(column, TARGET)
            r_score = df.stat.corr(column, "ml_risk_score")
        except Exception:  # noqa: BLE001
            r_burned, r_score = None, None
        rows.append({"field": column, "r_with_burned": r_burned,
                     "r_with_risk_score": r_score, "n": total})
    df.sparkSession.createDataFrame(rows).coalesce(1).write.mode("overwrite").json(
        f"{analytics_path}/factors"
    )

    (
        df.orderBy(F.col("ml_risk_score").desc())
        .limit(20)
        .select("ingestion_id", F.col("ml_risk_score").alias("risk_score"),
                F.col("ml_risk_level").alias("risk_level"), "power", "users", "eens",
                "burning_rate", "criticality", "location", TARGET)
        .coalesce(1).write.mode("overwrite").json(f"{analytics_path}/top_risk")
    )
    emit(f"aggregates written under {analytics_path}")


if __name__ == "__main__":
    sys.exit(main())
