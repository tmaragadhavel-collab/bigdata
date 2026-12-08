#!/usr/bin/env python3
"""
predict.py

Inference against a saved model version. Plain Python - no Spark, no HDFS -
because scoring a handful of records should not cost a JVM startup.

Reads a JSON request on stdin and writes a JSON response on stdout:

    {"records": [{"power": 112.5, "users": 94, ...}, ...],
     "version": "20261010T...",      # optional, defaults to SELECTED
     "threshold": 0.5}               # optional

What this does NOT claim: the probability returned is the model's score for
the historical "burned during 2020" label. It is not calibrated and is not a
forecast of future failure. The caller is expected to label it accordingly.

Security: only artifacts under the configured models directory are loaded.
A joblib file is executable content, so the path is resolved and checked to
be inside that directory before anything is read - a request can never point
the loader at an arbitrary file.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import joblib
import pandas as pd

from feature_schema import categorical_features, numeric_features


class PredictionError(RuntimeError):
    pass


def resolve_version(models_dir: Path, requested: str | None) -> str:
    if requested:
        return requested
    pointer = models_dir / "SELECTED"
    if not pointer.exists():
        raise PredictionError(
            "No model has been selected yet. Train one first "
            "(POST /api/ml/train)."
        )
    return pointer.read_text(encoding="utf-8").strip()


def load_model(models_dir: Path, version: str):
    """Load a model, refusing any path outside the models directory."""
    models_dir = models_dir.resolve()
    target = (models_dir / version).resolve()

    # Blocks '../' and absolute paths smuggled in through `version`.
    if not target.is_relative_to(models_dir):
        raise PredictionError(f"Refusing to load a model outside {models_dir}.")

    model_file = target / "model.joblib"
    if not model_file.exists():
        available = sorted(p.name for p in models_dir.iterdir() if p.is_dir())
        raise PredictionError(
            f"Model version '{version}' not found. Available: {available or 'none'}"
        )

    schema_file = target / "feature_schema.json"
    if not schema_file.exists():
        raise PredictionError(
            f"Model version '{version}' has no feature_schema.json; refusing "
            "to guess the expected feature order."
        )

    schema = json.loads(schema_file.read_text(encoding="utf-8"))
    return joblib.load(model_file), schema


def validate_records(
    records: list[dict[str, Any]], schema: dict
) -> tuple[pd.DataFrame, list[dict]]:
    """
    Coerce incoming records to the exact schema the model was fitted on.

    Missing features are left as NaN for the pipeline's imputer rather than
    being guessed here, but every substitution is reported back so the caller
    can see what was incomplete.
    """
    if not isinstance(records, list) or not records:
        raise PredictionError("'records' must be a non-empty array of objects.")
    if len(records) > 5000:
        raise PredictionError("At most 5000 records per request.")

    expected: list[str] = schema["features"]
    expected_names = [f["name"] for f in expected] if expected and isinstance(expected[0], dict) else list(expected)
    include_km = bool(schema.get("include_km_lt_override", False))
    numeric = set(numeric_features(include_km))
    categorical = set(categorical_features(include_km))

    notes: list[dict] = []
    rows: list[dict[str, Any]] = []

    for index, record in enumerate(records):
        if not isinstance(record, dict):
            raise PredictionError(f"Record {index} is not an object.")
        row: dict[str, Any] = {}
        missing: list[str] = []
        invalid: list[str] = []

        for name in expected_names:
            value = record.get(name)
            if value is None:
                missing.append(name)
                row[name] = None
                continue
            if name in numeric:
                try:
                    row[name] = float(value)
                except (TypeError, ValueError):
                    invalid.append(name)
                    row[name] = None
            elif name in categorical:
                row[name] = str(value)
            else:
                row[name] = value

        if missing or invalid:
            notes.append({"record_index": index, "missing": missing, "invalid": invalid})
        rows.append(row)

    frame = pd.DataFrame(rows, columns=expected_names)
    for column in expected_names:
        if column in categorical:
            # NaN would break the one-hot encoder's string handling.
            frame[column] = frame[column].astype(object).where(frame[column].notna(), None)
    return frame, notes


def explain_records(model, frame, schema: dict, baseline: dict | None) -> list[list[dict]]:
    """
    Per-feature explanation by occlusion.

    For each feature, replace its value with the fleet baseline (median for
    numeric, most common for categorical) and re-score. The drop in predicted
    probability is that feature's contribution FOR THIS ROW.

    Why this and not SHAP: it needs no extra dependency, it is exact for the
    question asked ("what does this value add versus a typical one"), and it
    is computed from the real model rather than from a formula. It is not a
    Shapley value and does not claim to be - interactions between features are
    attributed to whichever is occluded, so the contributions do not sum
    exactly to the prediction.
    """
    if baseline is None:
        return [[] for _ in range(len(frame))]

    expected = [f["name"] for f in schema["features"]]
    base_proba = model.predict_proba(frame)[:, 1]

    # One batched prediction per feature rather than per row-feature pair.
    deltas: dict[str, "pd.Series"] = {}
    for name in expected:
        if name not in baseline:
            continue
        occluded = frame.copy()
        occluded[name] = baseline[name]
        deltas[name] = base_proba - model.predict_proba(occluded)[:, 1]

    out: list[list[dict]] = []
    for i in range(len(frame)):
        items = [
            {
                "feature": name,
                "value": (None if pd.isna(frame.iloc[i][name]) else frame.iloc[i][name]),
                "baseline": baseline[name],
                "delta": float(series[i]),
            }
            for name, series in deltas.items()
        ]
        items.sort(key=lambda d: abs(d["delta"]), reverse=True)
        out.append(items)
    return out


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError as exc:
        print(json.dumps({"ok": False, "error": f"Invalid JSON on stdin: {exc}"}))
        return 1

    try:
        models_dir = Path(payload.get("models_dir") or "").expanduser()
        if not models_dir.exists():
            raise PredictionError(f"Models directory not found: {models_dir}")

        version = resolve_version(models_dir, payload.get("version"))
        model, schema = load_model(models_dir, version)

        threshold = float(payload.get("threshold", 0.5))
        if not 0.0 < threshold < 1.0:
            raise PredictionError("threshold must be between 0 and 1 (exclusive).")

        frame, notes = validate_records(payload.get("records", []), schema)

        proba = model.predict_proba(frame)[:, 1]

        explanations: list[list[dict]] = [[] for _ in range(len(frame))]
        if payload.get("explain") is True:
            explanations = explain_records(
                model, frame, schema, payload.get("baseline")
            )
        predictions = [
            {
                "index": i,
                "probability_burned": float(p),
                "predicted_class": int(p >= threshold),
                "predicted_label": "burned" if p >= threshold else "not_burned",
                **({"contributions": explanations[i]} if explanations[i] else {}),
            }
            for i, p in enumerate(proba)
        ]

        print(json.dumps({
            "ok": True,
            "model_version": version,
            "model_type": schema.get("model_type"),
            "threshold": threshold,
            "count": len(predictions),
            "predictions": predictions,
            "input_notes": notes,
            "disclaimer": (
                "Model score for the historical 'burned during 2020' label. "
                "Not calibrated and not a forecast of future failure."
            ),
        }))
        return 0

    except PredictionError as exc:
        print(json.dumps({"ok": False, "error": str(exc), "kind": "validation"}))
        return 2
    except Exception as exc:  # noqa: BLE001 - surface, never swallow
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}", "kind": "runtime"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
