#!/usr/bin/env python3
"""
spark/ingest_batch.py

The PySpark ingestion stage. Runs INSIDE WSL, invoked by the backend through
spark-submit (see backend/src/services/sparkService.ts).

    staged JSONL (one ingestion batch)
        -> Spark DataFrame
        -> clean / normalise / cast
        -> Parquet, append, partitioned by ingestion_date
        -> HDFS

RISK SCORING IS NOT DONE HERE ANY MORE.
    This job used to compute a formula-based "Analytical Risk Score" from
    hand-chosen weights. That has been removed: risk is now the trained
    model's predicted probability, produced by ml/score_dataset.py after
    ingestion. Keeping a second, disagreeing definition of risk in the
    pipeline would have been worse than having none.

    Consequence: a freshly ingested batch has no risk score until scoring
    runs. The backend triggers it automatically when a model exists, and the
    dashboard says so plainly when one does not. API

INCREMENTAL BY CONSTRUCTION
    The input is one ingestion's documents only, so this job never reprocesses
    history. It additionally filters on --ingestion-id as a belt-and-braces
    guard in case a staged file is ever reused.

APPEND, NEVER OVERWRITE
    The parquet writer uses mode("append") with partitionBy("ingestion_date").
    Earlier partitions are never touched. A retry of the SAME ingestion_id
    removes only that ingestion's own rows from its own partition first, so a
    retry cannot double-write.

The job prints exactly one machine-readable line for the backend to parse:

    SPARK_RESULT {"ok": true, "rows": 15873, ...}

Everything else is human-readable logging prefixed with [SPARK].
"""

from __future__ import annotations

import argparse
import json
import sys
import traceback
from datetime import datetime, timezone

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F
from pyspark.sql.types import DoubleType, IntegerType, StringType

#: Numeric columns the trained model consumes. Kept in step with
#: backend/ml/feature_schema.py; null-filled so scoring never sees a NaN.
MODEL_INPUT_FIELDS = [
    "burning_rate", "criticality", "maximum_discharge_density",
    "average_discharge_density", "self_protection", "eens", "users", "power",
    "location", "circuit_queue", "removable_connectors",
]

NUMERIC_FIELDS = [
    "location", "power", "self_protection", "average_discharge_density",
    "maximum_discharge_density", "burning_rate", "criticality",
    "removable_connectors", "users", "eens", "air_network", "circuit_queue",
    "network_length_km", "burned_transformers_2020",
]
INT_FIELDS = [
    "location", "self_protection", "criticality", "removable_connectors",
    "users", "air_network", "circuit_queue", "burned_transformers_2020",
]
STRING_FIELDS = ["client_type", "installation_type"]

# MongoDB internals and staging-only columns that must not reach analytics.
DROP_FIELDS = ["_id", "extra", "record_hash"]


def emit(message: str) -> None:
    print(f"[SPARK] {message}", flush=True)


def result(payload: dict) -> None:
    print(f"SPARK_RESULT {json.dumps(payload)}", flush=True)


def build_session(app_name: str) -> SparkSession:
    return (
        SparkSession.builder.appName(app_name)
        # Dynamic partition overwrite protects sibling partitions if a future
        # change ever switches a write to overwrite mode.
        .config("spark.sql.sources.partitionOverwriteMode", "dynamic")
        .config("spark.sql.parquet.compression.codec", "snappy")
        .config("spark.sql.session.timeZone", "UTC")
        .getOrCreate()
    )


def clean(df: DataFrame, ingestion_id: str, ingestion_date: str) -> DataFrame:
    """Drop Mongo internals, cast types, fill nulls, add derived fields."""
    for field in DROP_FIELDS:
        if field in df.columns:
            df = df.drop(field)

    # Guard: process only this batch even if handed a wider file.
    if "ingestion_id" in df.columns:
        df = df.filter(F.col("ingestion_id") == F.lit(ingestion_id))

    for field in NUMERIC_FIELDS:
        if field not in df.columns:
            # A dataset without an optional column still has to produce the
            # same schema, or Parquet partitions would diverge over time.
            df = df.withColumn(field, F.lit(None).cast(DoubleType()))
        target = IntegerType() if field in INT_FIELDS else DoubleType()
        df = df.withColumn(field, F.col(field).cast(target))

    for field in STRING_FIELDS:
        if field not in df.columns:
            df = df.withColumn(field, F.lit(None).cast(StringType()))
        df = df.withColumn(field, F.trim(F.col(field).cast(StringType())))

    # Null-fill the model's numeric inputs so an absent optional column does
    # not propagate nulls into the feature matrix at scoring time.
    for field in MODEL_INPUT_FIELDS:
        if field in df.columns:
            df = df.withColumn(field, F.coalesce(F.col(field), F.lit(0.0)))

    df = df.withColumn("ingestion_id", F.lit(ingestion_id))
    df = df.withColumn("ingestion_date", F.lit(ingestion_date))
    # Legacy rows have no source_row; keep the schema stable across partitions.
    if "source_row" not in df.columns:
        df = df.withColumn("source_row", F.lit(None).cast(IntegerType()))
    df = df.withColumn("processed_at", F.lit(datetime.now(timezone.utc).isoformat()))

    # Data-quality flag carried through to analytics, matching the dashboard.
    df = df.withColumn(
        "km_lt_suspect",
        F.when(F.col("network_length_km") > F.lit(1000.0), F.lit(True)).otherwise(F.lit(False)),
    )
    return df


def main() -> int:
    parser = argparse.ArgumentParser(description="Transformer ingestion batch -> Parquet on HDFS")
    parser.add_argument("--input", required=True, help="staged JSONL path (file:// or absolute)")
    parser.add_argument("--ingestion-id", required=True)
    parser.add_argument("--ingestion-date", required=True)
    parser.add_argument("--parquet-path", required=True)
    parser.add_argument("--processed-path", required=True)
    # Accepted for call-site compatibility; scoring owns the analytics now.
    parser.add_argument("--analytics-path", required=False, default="")
    args = parser.parse_args()

    spark = build_session(f"transformer-ingest-{args.ingestion_id}")
    spark.sparkContext.setLogLevel("WARN")

    try:
        source = args.input if "://" in args.input else f"file://{args.input}"
        emit(f"reading staged batch {source}")

        raw = spark.read.json(source)
        staged_count = raw.count()
        emit(f"{staged_count} staged documents read")
        if staged_count == 0:
            result({"ok": False, "error": "Staged file contained 0 documents"})
            return 2

        df = clean(raw, args.ingestion_id, args.ingestion_date)
        df = df.cache()
        rows = df.count()
        emit(f"{rows} records processed for ingestion {args.ingestion_id}")

        partition_path = f"{args.parquet_path}/ingestion_date={args.ingestion_date}"

        # Retry safety: remove ONLY this ingestion's own earlier output from its
        # own partition. Other ingestions sharing the date, and every other
        # partition, are untouched.
        hadoop_conf = spark._jsc.hadoopConfiguration()  # noqa: SLF001
        fs = spark._jvm.org.apache.hadoop.fs.FileSystem.get(  # noqa: SLF001
            spark._jvm.java.net.URI(args.parquet_path), hadoop_conf  # noqa: SLF001
        )
        part = spark._jvm.org.apache.hadoop.fs.Path(partition_path)  # noqa: SLF001
        if fs.exists(part):
            existing = spark.read.parquet(partition_path)
            if "ingestion_id" in existing.columns:
                remaining = existing.filter(F.col("ingestion_id") != F.lit(args.ingestion_id))
                if remaining.count() > 0:
                    emit("retry detected - rewriting partition without this ingestion's prior rows")
                    tmp = f"{args.parquet_path}/_retry_tmp_{args.ingestion_id}"
                    remaining.write.mode("overwrite").parquet(tmp)
                    fs.delete(part, True)
                    staged_back = spark.read.parquet(tmp)
                    staged_back.write.mode("append").parquet(partition_path)
                    fs.delete(spark._jvm.org.apache.hadoop.fs.Path(tmp), True)  # noqa: SLF001
                else:
                    emit("retry detected - clearing this ingestion's prior partition output")
                    fs.delete(part, True)

        emit(f"writing parquet (append, partitioned) -> {args.parquet_path}")
        (
            df.write.mode("append")
            .partitionBy("ingestion_date")
            .parquet(args.parquet_path)
        )

        emit(f"writing processed copy -> {args.processed_path}")
        (
            df.write.mode("append")
            .partitionBy("ingestion_date")
            .parquet(args.processed_path)
        )

        # Scoring and analytics deliberately do NOT happen here. The dashboard
        # figures come from the trained model, so the backend runs
        # ml/score_dataset.py after this job finishes. Until it does, the new
        # rows exist in Parquet with no risk score, which the UI states.
        emit("ingestion complete - risk scoring runs separately (ml/score_dataset.py)")

        result({
            "ok": True,
            "rows": rows,
            "parquet_path": partition_path,
            "analytics_path": args.analytics_path,
            "partition": f"ingestion_date={args.ingestion_date}",
            "scoring_required": True,
        })
        return 0

    except Exception as error:  # noqa: BLE001 - must be reported, not swallowed
        traceback.print_exc()
        result({"ok": False, "error": f"{type(error).__name__}: {error}"})
        return 1
    finally:
        spark.stop()


if __name__ == "__main__":
    sys.exit(main())
