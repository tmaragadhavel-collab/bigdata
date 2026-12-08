#!/usr/bin/env python3
"""
train_model.py

Trains and compares classifiers on the real HDFS Parquet dataset.

    HDFS Parquet --PySpark--> pandas --sklearn Pipeline--> model.joblib

Run through spark-submit so PySpark can reach the NameNode:

    $SPARK_HOME/bin/spark-submit backend/ml/train_model.py --help

Discipline enforced here:
  * preprocessing is fitted on the training split only, inside a Pipeline, so
    nothing from the test split can influence it
  * the test split is touched exactly once, at the end
  * hyperparameters are chosen by cross-validation on the training split
  * no resampling anywhere; class imbalance is handled with class weights,
    which does not fabricate rows
  * the model written to disk is the one that won on CROSS-VALIDATION, not the
    one that happened to score best on the test set

Emits one machine-readable line for the backend to parse:

    TRAIN_RESULT {"ok": true, "version": "...", ...}
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path

# The script is spark-submitted by absolute path; make sibling modules importable.
sys.path.insert(0, str(Path(__file__).resolve().parent))

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GridSearchCV, StratifiedKFold, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

import evaluate as ev
# data_loader is imported lazily inside main(): it pulls in PySpark, and the
# preprocessing definitions below must stay importable (and unit-testable)
# without a Spark distribution on the path.
from feature_schema import (
    TARGET,
    categorical_features,
    numeric_features,
    schema_document,
)

RANDOM_SEED = 42


def emit(message: str) -> None:
    print(f"[ML] {message}", flush=True)


def result(payload: dict) -> None:
    print(f"TRAIN_RESULT {json.dumps(payload)}", flush=True)


def build_preprocessor(include_km_lt: bool) -> ColumnTransformer:
    """
    Preprocessing is part of the Pipeline, never applied beforehand - that is
    what keeps the test split genuinely held out.
    """
    numeric = numeric_features(include_km_lt)
    categorical = categorical_features(include_km_lt)

    numeric_steps = Pipeline(
        steps=[
            ("impute", SimpleImputer(strategy="median")),
            ("scale", StandardScaler()),
        ]
    )
    categorical_steps = Pipeline(
        steps=[
            ("impute", SimpleImputer(strategy="most_frequent")),
            # Unseen categories at inference must not crash the service.
            ("encode", OneHotEncoder(handle_unknown="ignore", min_frequency=10)),
        ]
    )

    return ColumnTransformer(
        transformers=[
            ("numeric", numeric_steps, numeric),
            ("categorical", categorical_steps, categorical),
        ],
        remainder="drop",
    )


def candidate_models() -> dict[str, dict]:
    """
    class_weight='balanced' throughout: with ~4% positives, an unweighted fit
    simply predicts the majority class and never flags a failure.
    """
    return {
        "logistic_regression": {
            "estimator": LogisticRegression(
                max_iter=2000,
                class_weight="balanced",
                random_state=RANDOM_SEED,
            ),
            "grid": {
                "model__C": [0.01, 0.1, 1.0, 10.0],
                "model__penalty": ["l2"],
            },
            "role": "interpretable baseline",
        },
        "random_forest": {
            "estimator": RandomForestClassifier(
                class_weight="balanced_subsample",
                random_state=RANDOM_SEED,
                n_jobs=-1,
            ),
            "grid": {
                "model__n_estimators": [300],
                "model__max_depth": [6, 12, None],
                "model__min_samples_leaf": [1, 5, 20],
            },
            "role": "primary candidate",
        },
    }


def feature_importance(pipeline: Pipeline, name: str) -> list[dict] | None:
    """Importance in terms of the ENCODED feature names, where available."""
    try:
        pre: ColumnTransformer = pipeline.named_steps["preprocess"]
        names = list(pre.get_feature_names_out())
        model = pipeline.named_steps["model"]

        if hasattr(model, "feature_importances_"):
            values = model.feature_importances_
            kind = "gini_importance"
        elif hasattr(model, "coef_"):
            values = np.abs(model.coef_.ravel())
            kind = "abs_coefficient"
        else:
            return None

        pairs = sorted(
            ({"feature": n, "value": float(v)} for n, v in zip(names, values)),
            key=lambda d: d["value"],
            reverse=True,
        )
        for p in pairs:
            p["kind"] = kind
        return pairs[:25]
    except Exception as exc:  # noqa: BLE001 - never fail training over a report
        emit(f"could not compute feature importance for {name}: {exc}")
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Train transformer failure classifiers from HDFS")
    parser.add_argument("--source", help="HDFS path of the Parquet dataset")
    parser.add_argument("--models-dir", required=True, help="where to write the model version")
    parser.add_argument("--test-size", type=float, default=0.25)
    parser.add_argument("--cv-folds", type=int, default=5)
    parser.add_argument("--seed", type=int, default=RANDOM_SEED)
    parser.add_argument(
        "--include-km-lt", action="store_true",
        help="include the corrupted network_length_km column (not recommended)",
    )
    parser.add_argument("--job-id", default="")
    args = parser.parse_args()

    from data_loader import (  # noqa: PLC0415 - deliberate lazy import
        TrainingDataError,
        build_spark,
        load_training_frame,
        resolve_source,
    )

    include_km_lt = args.include_km_lt or os.environ.get("ML_INCLUDE_KM_LT", "").lower() in ("1", "true", "yes")
    started = datetime.now(timezone.utc)
    spark = build_spark(f"transformer-ml-train-{args.job_id or 'manual'}")
    spark.sparkContext.setLogLevel("WARN")

    try:
        source = resolve_source(args.source)
        emit(f"training source (HDFS): {source}")

        frame, report = load_training_frame(spark, source, include_km_lt=include_km_lt)
        emit(f"rows in source: {report.rows_in_source}")
        emit(f"rows used after validation: {report.rows_used}")
        emit(f"target '{TARGET}': {report.positives} burned / {report.negatives} not burned "
             f"({report.positives / max(report.rows_used, 1) * 100:.2f}% positive)")
        emit(f"features ({len(report.feature_columns)}): {report.feature_columns}")
        for key, count in report.excluded.items():
            emit(f"excluded {count} row(s): {key}")
        for warning in report.warnings:
            emit(f"warning: {warning}")

        # Spark has done its job; release the cluster resources before the
        # single-machine sklearn work begins.
        spark.stop()

        X = frame[report.feature_columns]
        y = frame[TARGET].astype(int).to_numpy()

        # Stratified so both splits keep the ~4% positive rate.
        X_train, X_test, y_train, y_test = train_test_split(
            X, y,
            test_size=args.test_size,
            random_state=args.seed,
            stratify=y,
        )
        emit(f"split: train={len(X_train)} (pos {int(y_train.sum())}) "
             f"test={len(X_test)} (pos {int(y_test.sum())}), seed={args.seed}")

        cv = StratifiedKFold(n_splits=args.cv_folds, shuffle=True, random_state=args.seed)
        trained: dict[str, dict] = {}
        best_name, best_cv = None, -np.inf

        for name, spec in candidate_models().items():
            emit(f"training {name} ({spec['role']}) ...")
            pipeline = Pipeline(
                steps=[
                    ("preprocess", build_preprocessor(include_km_lt)),
                    ("model", spec["estimator"]),
                ]
            )
            # average_precision = PR AUC, the right selection metric when the
            # positive class is rare; ROC AUC is too forgiving here.
            search = GridSearchCV(
                pipeline,
                param_grid=spec["grid"],
                scoring="average_precision",
                cv=cv,
                n_jobs=-1,
                refit=True,
            )
            search.fit(X_train, y_train)

            cv_score = float(search.best_score_)
            emit(f"  best CV PR AUC = {cv_score:.4f} with {search.best_params_}")

            # The test split is scored once, here, and never used for choosing.
            proba = search.best_estimator_.predict_proba(X_test)[:, 1]
            metrics = ev.evaluate_binary(y_test, proba)
            metrics["cv_pr_auc"] = cv_score
            metrics["best_params"] = {k: str(v) for k, v in search.best_params_.items()}
            metrics["interpretation"] = ev.interpret(metrics)

            # Threshold tuned on TRAIN predictions, reported for reference only.
            train_proba = search.best_estimator_.predict_proba(X_train)[:, 1]
            metrics["suggested_threshold_from_train"] = ev.best_threshold_by_f1(
                y_train, train_proba
            )

            emit(f"  test ROC AUC = {metrics['roc_auc']:.4f} | "
                 f"PR AUC = {metrics['pr_auc']:.4f} (baseline {metrics['pr_auc_baseline']:.4f}) | "
                 f"recall(burned) = {metrics['per_class']['burned']['recall']:.3f}")
            emit(f"  verdict: {metrics['interpretation']}")

            trained[name] = {
                "pipeline": search.best_estimator_,
                "metrics": metrics,
                "role": spec["role"],
                "importance": feature_importance(search.best_estimator_, name),
            }

            if cv_score > best_cv:
                best_cv, best_name = cv_score, name

        if best_name is None:
            raise RuntimeError("no model was trained")

        emit(f"selected '{best_name}' on cross-validated PR AUC ({best_cv:.4f}), "
             "not on test performance")

        # ------------------------------------------------------- persist ---
        version = started.strftime("%Y%m%dT%H%M%SZ")
        out_dir = Path(args.models_dir) / version
        out_dir.mkdir(parents=True, exist_ok=True)

        joblib.dump(trained[best_name]["pipeline"], out_dir / "model.joblib")

        metrics_doc = {
            "selected_model": best_name,
            "selection_metric": "cross-validated average_precision (PR AUC)",
            "selection_score": best_cv,
            "models": {
                name: {
                    "role": info["role"],
                    "metrics": info["metrics"],
                    "feature_importance": info["importance"],
                }
                for name, info in trained.items()
            },
            "analytical_score_reference": {
                "note": (
                    "The dashboard's formula-based Analytical Risk Score has an "
                    "in-sample ROC AUC near 0.41 against this same target, i.e. "
                    "inverted. It is listed as a diagnostic baseline only and was "
                    "not used as a feature, a label, or a selection criterion."
                )
            },
        }
        (out_dir / "metrics.json").write_text(json.dumps(metrics_doc, indent=2), encoding="utf-8")

        schema = schema_document(include_km_lt)
        (out_dir / "feature_schema.json").write_text(json.dumps(schema, indent=2), encoding="utf-8")

        finished = datetime.now(timezone.utc)
        metadata = {
            "version": version,
            "model_type": best_name,
            "created_at": finished.isoformat(timespec="seconds"),
            "training_started_at": started.isoformat(timespec="seconds"),
            "duration_seconds": (finished - started).total_seconds(),
            "hdfs_source": report.source_path,
            "partitions": report.partitions,
            "rows_in_source": report.rows_in_source,
            "rows_used": report.rows_used,
            "target_column": TARGET,
            "label_distribution": {
                "burned": report.positives,
                "not_burned": report.negatives,
                "positive_rate": report.positives / max(report.rows_used, 1),
            },
            "feature_columns": report.feature_columns,
            "numeric_features": numeric_features(include_km_lt),
            "categorical_features": categorical_features(include_km_lt),
            "excluded_rows": report.excluded,
            "data_validation_warnings": report.warnings,
            "split": {
                "strategy": "stratified random split on the target",
                "test_size": args.test_size,
                "seed": args.seed,
                "train_rows": int(len(X_train)),
                "test_rows": int(len(X_test)),
                "train_positives": int(y_train.sum()),
                "test_positives": int(y_test.sum()),
                "duplicates_removed_before_split": report.excluded.get("exact_duplicates", 0),
            },
            "cv": {"folds": args.cv_folds, "scoring": "average_precision"},
            "preprocessing": {
                "numeric": "median impute -> standard scale",
                "categorical": "most-frequent impute -> one-hot (handle_unknown=ignore, min_frequency=10)",
                "resampling": "none - class_weight used instead, so no rows are fabricated",
            },
            "dependencies": {
                "python": platform.python_version(),
                "scikit-learn": sklearn.__version__,
                "pandas": pd.__version__,
                "numpy": np.__version__,
                "joblib": joblib.__version__,
            },
            "limitations": [
                "Historical binary classification of a 2020 outcome. This does "
                "not predict WHEN a transformer will fail.",
                "The dataset has no timestamps and no sensor readings, so no "
                "temporal validation is possible; the split is random, not "
                "chronological.",
                "Probabilities are not calibrated and must not be read as "
                "true failure probabilities.",
                "Trained on one year of outcomes for one fleet; it should not "
                "be assumed to transfer to another fleet or period.",
            ],
        }
        (out_dir / "model_metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")

        # The pointer the serving layer reads to find the active model.
        (Path(args.models_dir) / "SELECTED").write_text(version, encoding="utf-8")

        emit(f"artifacts written to {out_dir}")
        result({
            "ok": True,
            "version": version,
            "selected_model": best_name,
            "models_dir": str(out_dir),
            "rows_used": report.rows_used,
            "positives": report.positives,
            "test_roc_auc": trained[best_name]["metrics"]["roc_auc"],
            "test_pr_auc": trained[best_name]["metrics"]["pr_auc"],
        })
        return 0

    except TrainingDataError as exc:
        emit(f"TRAINING DATA ERROR: {exc}")
        result({"ok": False, "error": str(exc), "kind": "data"})
        return 2
    except Exception as exc:  # noqa: BLE001 - must be reported, never swallowed
        traceback.print_exc()
        result({"ok": False, "error": f"{type(exc).__name__}: {exc}", "kind": "runtime"})
        return 1
    finally:
        try:
            spark.stop()
        except Exception:  # noqa: BLE001 - already stopped in the happy path
            pass


if __name__ == "__main__":
    sys.exit(main())
