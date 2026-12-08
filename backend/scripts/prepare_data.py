#!/usr/bin/env python3
"""
prepare_data.py - Dataset_Year_2020.csv  ->  public/data/transformers.json
                                         ->  public/data/data_quality.json

Project: Predictive Maintenance and Risk Analytics of Power Transformers

WHAT THIS SCRIPT DOES NOT DO
----------------------------
It never generates, imputes, smooths or invents a single value. Every number in
the JSON output comes from a cell of the source CSV. Rows that look like exact
duplicates of another row are FLAGGED (`isDuplicate`), never dropped: the
dataset has no ID column, so two identical rows may be two genuinely different
transformers with identical characteristics.

The only transformations applied are:
  * header -> camelCase field-name mapping (originals preserved in the output)
  * a deterministic row-order ID (TR-00001 ...), because the CSV has no ID
  * two derived boolean quality flags: `kmLtSuspect`, `isDuplicate`

USAGE
-----
    python scripts/prepare_data.py
    python scripts/prepare_data.py --sample 2000 --seed 42
    python scripts/prepare_data.py --csv path/to/Dataset_Year_2020.csv

Requirements:  pip install pandas

TODO(HADOOP): this script is the local stand-in for the Pig/PySpark ETL stage.
In the Hadoop deployment the raw CSV lands in HDFS, a Hive external table is
defined over it, Pig performs this cleaning/flagging pass, and PySpark writes
the enriched dataset back to HDFS instead of to public/data/*.json.
"""

from __future__ import annotations

import argparse
import csv as csv_module
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    import pandas as pd
except ImportError:  # pragma: no cover
    sys.exit(
        "pandas is required.\n"
        "  Install it with:  pip install pandas\n"
        "  Then re-run:      python scripts/prepare_data.py"
    )

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CSV = PROJECT_ROOT / "data" / "raw" / "Dataset_Year_2020.csv"
OUT_DIR = PROJECT_ROOT / "public" / "data"

EXPECTED_ROWS = 15873
EXPECTED_COLUMNS = 16

# Original CSV header  ->  internal field name.
# Keys are matched after collapsing whitespace and stripping a trailing ':',
# case-insensitively, so stray spaces/colons in the real file are tolerated.
HEADER_MAP: dict[str, str] = {
    "LOCATION": "location",
    "POWER": "power",
    "SELF-PROTECTION": "selfProtection",
    "Average earth discharge density DDT [Rays/km^2-ano]": "ddtAvg",
    "Maximum ground discharge density DDT [Rays/km^2-ano]": "ddtMax",
    "Burning rate [Failures/year]": "burningRate",
    "Criticality according to previous study for ceramics level": "criticality",
    "Removable connectors": "removableConnectors",
    "Type of clients": "clientType",
    "Number of users": "users",
    "Electric power not supplied EENS [kWh]": "eens",
    "Type of installation": "installationType",
    "Air network": "airNetwork",
    "Circuit Queue": "circuitQueue",
    "km of network LT": "kmLt",
    "Burned transformers 2020": "burned",
}

# Fallback matching: a distinctive substring of the header -> field name.
# Used only when the exact header is not found, which covers encoding damage on
# the accented "ano" and minor spelling variations in the source file.
FUZZY_MAP: list[tuple[str, str]] = [
    ("average earth discharge", "ddtAvg"),
    ("maximum ground discharge", "ddtMax"),
    ("burning rate", "burningRate"),
    ("criticality", "criticality"),
    ("removable connector", "removableConnectors"),
    ("type of client", "clientType"),
    ("number of user", "users"),
    ("not supplied", "eens"),
    ("type of installation", "installationType"),
    ("air network", "airNetwork"),
    ("circuit queue", "circuitQueue"),
    ("km of network", "kmLt"),
    ("burned transformer", "burned"),
    ("self-protection", "selfProtection"),
    ("self protection", "selfProtection"),
    ("location", "location"),
    ("power", "power"),
]

NUMERIC_FIELDS = [
    "location", "power", "selfProtection", "ddtAvg", "ddtMax", "burningRate",
    "criticality", "removableConnectors", "users", "eens", "airNetwork",
    "circuitQueue", "kmLt", "burned",
]
CATEGORICAL_FIELDS = ["clientType", "installationType"]

INT_FIELDS = [
    "location", "selfProtection", "criticality", "removableConnectors",
    "users", "airNetwork", "circuitQueue", "burned",
]

# "km of network LT" above this value is almost certainly a decimal-separator /
# locale artifact (e.g. 212569 probably meant 0.212569). UNVERIFIED - the raw
# value is kept and only a flag is raised.
KM_LT_SUSPECT_THRESHOLD = 1000.0


def normalise_header(raw: str) -> str:
    """Collapse whitespace and drop a trailing colon, for tolerant matching."""
    return " ".join(str(raw).replace("\ufeff", "").split()).rstrip(":").strip()


def build_rename_map(columns: list[str]) -> tuple[dict[str, str], dict[str, str]]:
    """Return (csv_header -> field, field -> original csv_header)."""
    exact = {normalise_header(k).lower(): v for k, v in HEADER_MAP.items()}
    rename: dict[str, str] = {}
    originals: dict[str, str] = {}

    for col in columns:
        key = normalise_header(col).lower()
        field = exact.get(key)
        if field is None:
            for needle, candidate in FUZZY_MAP:
                if needle in key and candidate not in rename.values():
                    field = candidate
                    break
        if field is None:
            print("  ! unmapped column kept as-is: " + repr(col), file=sys.stderr)
            continue
        rename[col] = field
        originals[field] = str(col)

    return rename, originals


def sniff_delimiter(path: Path) -> str:
    with path.open("r", encoding="utf-8-sig", errors="replace") as fh:
        head = fh.read(8192)
    try:
        return csv_module.Sniffer().sniff(head, delimiters=",;\t|").delimiter
    except csv_module.Error:
        return ","


def jsonable(value: object) -> object:
    """Reduce to float/int/str/None; NaN and infinities become None."""
    if value is None:
        return None
    if isinstance(value, bool):
        return bool(value)
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return None
        rounded = round(value, 6)
        return int(rounded) if rounded.is_integer() else rounded
    if isinstance(value, int):
        return int(value)
    return str(value)


def numeric_profile(series: "pd.Series") -> dict[str, object]:
    clean = pd.to_numeric(series, errors="coerce").dropna()
    if clean.empty:
        return {"kind": "numeric", "count": 0}
    return {
        "kind": "numeric",
        "count": int(clean.size),
        "min": jsonable(float(clean.min())),
        "max": jsonable(float(clean.max())),
        "mean": jsonable(float(clean.mean())),
        "median": jsonable(float(clean.median())),
        "p90": jsonable(float(clean.quantile(0.90))),
        "p99": jsonable(float(clean.quantile(0.99))),
        "zeroCount": int((clean == 0).sum()),
        "distinctCount": int(clean.nunique()),
    }


def categorical_profile(series: "pd.Series") -> dict[str, object]:
    counts = series.astype(str).value_counts()
    return {
        "kind": "categorical",
        "count": int(series.notna().sum()),
        "distinctCount": int(counts.size),
        "categories": [
            {"value": str(idx), "count": int(cnt)} for idx, cnt in counts.items()
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Convert Dataset_Year_2020.csv into the dashboard JSON snapshot."
    )
    parser.add_argument("--csv", type=Path, default=DEFAULT_CSV, help="source CSV path")
    parser.add_argument(
        "--sample", type=int, default=0,
        help="emit only N rows (deterministic); 0 = all rows (default)",
    )
    parser.add_argument("--seed", type=int, default=42, help="sampling seed (default 42)")
    parser.add_argument("--out-dir", type=Path, default=OUT_DIR, help="output directory")
    parser.add_argument("--indent", action="store_true", help="pretty-print the JSON")
    args = parser.parse_args()

    csv_path: Path = args.csv
    if not csv_path.exists():
        print(
            "ERROR: source CSV not found.\n"
            "  Expected at: " + str(csv_path) + "\n\n"
            "  1. Copy your dataset to that path, i.e.\n"
            "     " + str(DEFAULT_CSV) + "\n"
            "  2. Re-run:  python scripts/prepare_data.py\n"
            "     (or point at it directly:\n"
            "      python scripts/prepare_data.py --csv \"C:/path/to/Dataset_Year_2020.csv\")\n\n"
            "  The dashboard cannot start without public/data/transformers.json and\n"
            "  this script is the only thing that writes it. Nothing is fabricated\n"
            "  as a stand-in.",
            file=sys.stderr,
        )
        return 2

    delimiter = sniff_delimiter(csv_path)
    print("Reading " + str(csv_path) + "  (delimiter " + repr(delimiter) + ")")
    raw = pd.read_csv(csv_path, sep=delimiter, encoding="utf-8-sig", dtype=str)
    print("  raw shape: {0} rows x {1} columns".format(raw.shape[0], raw.shape[1]))

    rename, originals = build_rename_map(list(raw.columns))
    df = raw.rename(columns=rename)

    missing = [f for f in HEADER_MAP.values() if f not in df.columns]
    if missing:
        print("  ! missing expected fields: " + str(missing), file=sys.stderr)

    # --- type coercion (no imputation: unparseable cells stay null) ---------
    for field in NUMERIC_FIELDS:
        if field in df.columns:
            column = df[field]
            if column.dtype == object:
                column = column.str.strip()
            df[field] = pd.to_numeric(column, errors="coerce")
    for field in CATEGORICAL_FIELDS:
        if field in df.columns:
            df[field] = df[field].astype(str).str.strip()

    if raw.shape[0] != EXPECTED_ROWS:
        print(
            "  NOTE: row count {0} != documented {1}. The dashboard reads the "
            "real count from data_quality.json, so it reports what is actually "
            "here.".format(raw.shape[0], EXPECTED_ROWS),
            file=sys.stderr,
        )

    # --- quality flags (computed BEFORE any sampling, over the whole file) ---
    value_cols = [c for c in df.columns if c in HEADER_MAP.values()]
    dup_any = df.duplicated(subset=value_cols, keep=False)
    dup_extra = df.duplicated(subset=value_cols, keep="first")
    df["isDuplicate"] = dup_any
    if "kmLt" in df.columns:
        df["kmLtSuspect"] = df["kmLt"].fillna(0) > KM_LT_SUSPECT_THRESHOLD
    else:
        df["kmLtSuspect"] = False

    # --- deterministic row-order IDs (the CSV has NO id column) -------------
    df.insert(0, "id", ["TR-{0:05d}".format(i + 1) for i in range(len(df))])
    df.insert(1, "rowIndex", range(len(df)))

    full_row_count = len(df)

    # --- data quality report over the FULL dataset ---------------------------
    columns_report: list[dict[str, object]] = []
    for field, original in originals.items():
        series = df[field]
        profile = (
            categorical_profile(series)
            if field in CATEGORICAL_FIELDS
            else numeric_profile(series)
        )
        entry: dict[str, object] = {
            "field": field,
            "originalHeader": original,
            "nullCount": int(series.isna().sum()),
        }
        entry.update(profile)
        columns_report.append(entry)

    quality: dict[str, object] = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sourceFile": csv_path.name,
        "datasetYear": 2020,
        "rowCount": full_row_count,
        "columnCount": len(originals),
        "expectedRowCount": EXPECTED_ROWS,
        "expectedColumnCount": EXPECTED_COLUMNS,
        "duplicateRowCount": int(dup_extra.sum()),
        "duplicateGroupRowCount": int(dup_any.sum()),
        "kmLtSuspectCount": int(df["kmLtSuspect"].sum()),
        "totalNullCount": int(df[value_cols].isna().sum().sum()),
        "columns": columns_report,
        "notes": [
            "The dataset has no ID column. IDs TR-00001... are assigned by row "
            "order and are a presentation convenience, not a real asset tag.",
            "The dataset has no timestamps and no sensor fields. It is a static "
            "2020 reliability snapshot, not a time series.",
            "isDuplicate marks every row identical to at least one other row. "
            "duplicateRowCount counts only the extra copies. No row is dropped: "
            "without an ID column, identical rows may be different transformers "
            "that happen to share every characteristic.",
            "kmLtSuspect marks 'km of network LT' > 1000, likely a decimal-"
            "separator/locale artifact (e.g. 212569 probably meant 0.212569). "
            "UNVERIFIED. The raw value is kept and the column is excluded from "
            "the risk score (weight 0, configurable).",
            "'Air network' is effectively constant (~99.8% are 1), so it carries "
            "no discriminating information and is excluded from the risk score.",
            "LOCATION is binary 0/1 with unknown meaning. It is displayed as "
            "'Location 0' / 'Location 1' and never interpreted as urban/rural.",
        ],
    }

    # --- optional deterministic sample --------------------------------------
    sampled = False
    if args.sample and args.sample < full_row_count:
        df = df.sample(n=args.sample, random_state=args.seed).sort_values("rowIndex")
        sampled = True
        print("  sampled {0} rows (seed {1})".format(len(df), args.seed))

    quality["loadedRowCount"] = int(len(df))
    quality["sampled"] = sampled
    quality["sampleSeed"] = args.seed if sampled else None

    # --- emit ---------------------------------------------------------------
    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    records: list[dict[str, object]] = []
    for row in df.to_dict(orient="records"):
        record: dict[str, object] = {
            "id": str(row["id"]),
            "rowIndex": int(row["rowIndex"]),
        }
        for field in HEADER_MAP.values():
            if field not in df.columns:
                continue
            value = jsonable(row[field])
            if field in INT_FIELDS and isinstance(value, (int, float)):
                value = int(value)
            record[field] = value
        record["kmLtSuspect"] = bool(row["kmLtSuspect"])
        record["isDuplicate"] = bool(row["isDuplicate"])
        records.append(record)

    payload = {
        "meta": {
            "sourceFile": csv_path.name,
            "datasetYear": 2020,
            "generatedAt": quality["generatedAt"],
            "totalRowCount": full_row_count,
            "loadedRowCount": len(records),
            "columnCount": quality["columnCount"],
            "sampled": sampled,
            "sampleSeed": quality["sampleSeed"],
            "idScheme": "row-order (dataset has no ID column)",
            "hasTimestamps": False,
            "hasSensorFields": False,
            "originalHeaders": originals,
        },
        "transformers": records,
    }

    indent = 2 if args.indent else None
    separators = None if args.indent else (",", ":")

    transformers_path = out_dir / "transformers.json"
    quality_path = out_dir / "data_quality.json"

    with transformers_path.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=indent, separators=separators)
    with quality_path.open("w", encoding="utf-8") as fh:
        json.dump(quality, fh, ensure_ascii=False, indent=2)

    size_mb = transformers_path.stat().st_size / (1024 * 1024)
    print("\nWrote {0}  ({1:.2f} MB, {2} records)".format(
        transformers_path, size_mb, len(records)))
    print("Wrote " + str(quality_path))
    print(
        "\nData quality summary:"
        "\n  rows ................. {0}"
        "\n  columns .............. {1}"
        "\n  null cells ........... {2}"
        "\n  duplicate extra rows . {3}"
        "\n  rows in dup groups ... {4}"
        "\n  kmLt suspect (>1000) . {5}".format(
            full_row_count,
            quality["columnCount"],
            quality["totalNullCount"],
            quality["duplicateRowCount"],
            quality["duplicateGroupRowCount"],
            quality["kmLtSuspectCount"],
        )
    )
    print("\nNext:  npm install  &&  npm run dev")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
