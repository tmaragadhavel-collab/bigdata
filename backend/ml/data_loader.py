"""
data_loader.py

Reads the training data from HDFS with PySpark and hands back a validated
pandas frame.

Rules this module enforces:
  * HDFS is the only source. There is no MongoDB path, no local CSV path and
    no synthetic fallback - if HDFS is unreachable or the dataset is missing,
    it raises.
  * Nothing is silently dropped. Every excluded row is counted with a reason
    and reported back to the caller.
  * The target is validated as a genuine binary historical label before any
    training happens.

Spark does the reading and the column work (it is the scalable part); the
frame is then collected to pandas for scikit-learn, which is appropriate at
this size - roughly 16k rows and 13 features.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F
from pyspark.sql.utils import AnalysisException

from feature_schema import (
    TARGET,
    categorical_features,
    feature_names,
    numeric_features,
)


class TrainingDataError(RuntimeError):
    """Raised when the HDFS source cannot be used for training."""


@dataclass
class LoadReport:
    """Everything the caller needs to describe what was loaded, honestly."""

    source_path: str
    rows_in_source: int = 0
    rows_used: int = 0
    positives: int = 0
    negatives: int = 0
    excluded: dict[str, int] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    feature_columns: list[str] = field(default_factory=list)
    target_column: str = TARGET
    partitions: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "source_path": self.source_path,
            "rows_in_source": self.rows_in_source,
            "rows_used": self.rows_used,
            "positives": self.positives,
            "negatives": self.negatives,
            "positive_rate": (
                self.positives / self.rows_used if self.rows_used else 0.0
            ),
            "excluded": self.excluded,
            "warnings": self.warnings,
            "feature_columns": self.feature_columns,
            "target_column": self.target_column,
            "partitions": self.partitions,
        }


def build_spark(app_name: str = "transformer-ml") -> SparkSession:
    return (
        SparkSession.builder.appName(app_name)
        .config("spark.sql.session.timeZone", "UTC")
        .getOrCreate()
    )


def resolve_source(explicit: str | None = None) -> str:
    """
    Decide which HDFS path to train from.

    Preference order, matching the project's own pipeline:
      1. an explicit --source argument
      2. ML_TRAINING_SOURCE from the environment
      3. the processed Parquet dataset (the normal case)

    Nothing here points at MongoDB or a local file; the training source is
    always HDFS.
    """
    if explicit:
        return explicit
    from_env = os.environ.get("ML_TRAINING_SOURCE", "").strip()
    if from_env:
        return from_env
    namenode = os.environ.get("HDFS_NAMENODE_URL", "hdfs://localhost:9000").rstrip("/")
    parquet = os.environ.get("HDFS_PARQUET_PATH", "/bigdata/transformer/parquet")
    return f"{namenode}{parquet}"


def read_parquet(spark: SparkSession, source: str) -> DataFrame:
    """Read the Parquet dataset, failing loudly if HDFS cannot serve it."""
    try:
        # mergeSchema: partitions written at different times may differ by a
        # column, and without it Spark infers from one file and the rest break.
        df = spark.read.option("mergeSchema", "true").parquet(source)
        # Force contact with the NameNode now so connectivity problems surface
        # here with a clear message rather than deep inside training.
        df.schema  # noqa: B018
        return df
    except AnalysisException as exc:
        raise TrainingDataError(
            f"Could not read the training dataset at {source}.\n"
            f"Spark reported: {exc}\n"
            "Check that the NameNode is running (jps should list NameNode) and "
            "that the path exists (hdfs dfs -ls <path>)."
        ) from exc
    except Exception as exc:  # noqa: BLE001 - connectivity surfaces in many forms
        raise TrainingDataError(
            f"HDFS appears to be unavailable while reading {source}.\n"
            f"Underlying error: {type(exc).__name__}: {exc}\n"
            "Start HDFS with /usr/local/hadoop/sbin/start-dfs.sh and retry."
        ) from exc


def validate_target(df: DataFrame, report: LoadReport) -> None:
    """
    Confirm the target really is a binary historical label.

    Stops rather than guessing if the encoding is anything other than {0, 1}
    with both classes present.
    """
    if TARGET not in df.columns:
        raise TrainingDataError(
            f"Target column '{TARGET}' is not present in the dataset. "
            f"Available columns: {sorted(df.columns)}"
        )

    rows = (
        df.groupBy(TARGET).count().orderBy(TARGET).collect()
    )
    observed = {r[TARGET]: r["count"] for r in rows}

    nulls = observed.pop(None, 0)
    if nulls:
        report.excluded["target_null"] = nulls
        report.warnings.append(
            f"{nulls} row(s) have a null target and were excluded."
        )

    unexpected = {k: v for k, v in observed.items() if k not in (0, 1)}
    if unexpected:
        raise TrainingDataError(
            f"Target '{TARGET}' is not a clean binary label. "
            f"Unexpected values: {unexpected}. "
            "Expected only 0 (not burned) and 1 (burned). "
            "Stopping rather than guessing an encoding."
        )

    if len(observed) < 2:
        raise TrainingDataError(
            f"Target '{TARGET}' has only one class present: {observed}. "
            "A classifier cannot be trained or evaluated on this."
        )

    report.positives = int(observed.get(1, 0))
    report.negatives = int(observed.get(0, 0))


def load_training_frame(
    spark: SparkSession,
    source: str,
    include_km_lt: bool = False,
    drop_duplicates: bool = True,
):
    """
    Returns ``(pandas.DataFrame, LoadReport)``.

    The frame contains exactly the feature columns plus the target.
    """
    report = LoadReport(source_path=source)
    df = read_parquet(spark, source)

    report.rows_in_source = df.count()
    if report.rows_in_source == 0:
        raise TrainingDataError(
            f"The dataset at {source} is empty. Ingest data before training."
        )

    if "ingestion_date" in df.columns:
        report.partitions = sorted(
            str(r[0]) for r in df.select("ingestion_date").distinct().collect()
        )

    validate_target(df, report)

    features = feature_names(include_km_lt)
    missing = [c for c in features if c not in df.columns]
    if missing:
        raise TrainingDataError(
            f"Feature column(s) missing from the dataset: {missing}. "
            "The Parquet schema does not match feature_schema.py."
        )

    selected = df.select(*features, TARGET)

    # --- drop rows with an unusable target -------------------------------
    before = selected.count()
    selected = selected.filter(F.col(TARGET).isin(0, 1))
    dropped_target = before - selected.count()
    if dropped_target:
        report.excluded["target_null_or_invalid"] = dropped_target

    # --- drop rows with a null feature -----------------------------------
    # Counted per column first so the report says WHICH column caused it.
    null_counts = selected.select(
        *[F.sum(F.col(c).isNull().cast("int")).alias(c) for c in features]
    ).collect()[0].asDict()
    for column, count in null_counts.items():
        if count:
            report.warnings.append(f"{count} null value(s) in feature '{column}'.")

    before = selected.count()
    selected = selected.dropna(subset=features)
    dropped_nulls = before - selected.count()
    if dropped_nulls:
        report.excluded["null_features"] = dropped_nulls

    # --- duplicates -------------------------------------------------------
    # Exact duplicates matter here: with a random split the same row can land
    # in both train and test, which inflates test scores. They are removed
    # BEFORE splitting rather than after.
    if drop_duplicates:
        before = selected.count()
        selected = selected.dropDuplicates()
        dropped_dupes = before - selected.count()
        if dropped_dupes:
            report.excluded["exact_duplicates"] = dropped_dupes
            report.warnings.append(
                f"{dropped_dupes} exact duplicate row(s) removed before the "
                "train/test split, so an identical row cannot appear in both."
            )

    pdf = selected.toPandas()
    report.rows_used = int(len(pdf))
    report.feature_columns = features

    # Recount the classes on what will actually be trained.
    report.positives = int((pdf[TARGET] == 1).sum())
    report.negatives = int((pdf[TARGET] == 0).sum())

    if report.positives < 20:
        report.warnings.append(
            f"Only {report.positives} positive example(s). Evaluation will be "
            "unreliable and metrics should not be trusted."
        )

    # Categoricals must be strings for the encoder; nulls were already dropped.
    for column in categorical_features(include_km_lt):
        pdf[column] = pdf[column].astype(str)
    for column in numeric_features(include_km_lt):
        pdf[column] = pdf[column].astype(float)

    return pdf, report
