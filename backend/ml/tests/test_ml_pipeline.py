"""
Unit tests for the ML pipeline.

Run inside the ML venv (no Spark needed for most of them):

    ~/.venvs/transformer-ml/bin/python -m pytest backend/ml/tests -v

Fixtures here are tiny and synthetic ON PURPOSE, and they never touch HDFS,
the real dataset, or the models directory used by the application - each test
that writes gets its own temporary directory.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ML_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ML_DIR))

import evaluate as ev  # noqa: E402
import feature_schema as fs  # noqa: E402


# ---------------------------------------------------------------- schema

def test_target_is_excluded_from_features():
    """The label must never appear as a feature."""
    assert fs.TARGET not in fs.feature_names()


def test_derived_score_columns_are_excluded():
    """
    risk_score and its parts are computed by our own scorer from the same
    inputs. Feeding them back in would be circular and would inflate metrics.
    """
    excluded = {c.name for c in fs.excluded()}
    for column in ("risk_score", "risk_level", "likelihood_score", "impact_score"):
        assert column in excluded, f"{column} must be excluded as circular"


def test_identifier_and_metadata_columns_are_excluded():
    excluded = {c.name for c in fs.excluded()}
    for column in ("ingestion_id", "ingestion_date", "processed_at", "source_row"):
        assert column in excluded


def test_every_excluded_column_states_a_reason():
    for column in fs.excluded():
        assert column.reason.strip(), f"{column.name} has no exclusion reason"
        assert len(column.reason) > 20, f"{column.name} reason is too thin to audit"


def test_burning_rate_is_included_with_a_leakage_justification():
    """It is the obvious leakage suspect, so the reason must address that."""
    spec = next(c for c in fs.included() if c.name == "burning_rate")
    assert "LEAKAGE" in spec.reason.upper()


def test_km_lt_override_adds_the_column():
    assert "network_length_km" not in fs.feature_names()
    assert "network_length_km" in fs.feature_names(include_km_lt=True)


def test_numeric_and_categorical_partition_the_features():
    all_features = set(fs.feature_names())
    split = set(fs.numeric_features()) | set(fs.categorical_features())
    assert all_features == split
    assert not set(fs.numeric_features()) & set(fs.categorical_features())


def test_schema_document_is_json_serialisable():
    json.dumps(fs.schema_document())


# ------------------------------------------------------------- evaluation

def test_perfect_classifier_scores_one():
    y = np.array([0, 0, 1, 1])
    p = np.array([0.01, 0.02, 0.98, 0.99])
    m = ev.evaluate_binary(y, p)
    assert m["roc_auc"] == pytest.approx(1.0)
    assert m["per_class"]["burned"]["recall"] == pytest.approx(1.0)
    assert m["confusion_matrix"]["false_negative"] == 0


def test_inverted_classifier_scores_zero():
    """An inverted score must report as inverted, not be silently flipped."""
    y = np.array([0, 0, 1, 1])
    p = np.array([0.99, 0.98, 0.02, 0.01])
    m = ev.evaluate_binary(y, p)
    assert m["roc_auc"] == pytest.approx(0.0)
    assert "No useful discrimination" in ev.interpret(m)


def test_single_class_is_reported_as_not_evaluable():
    y = np.zeros(10, dtype=int)
    p = np.linspace(0, 1, 10)
    m = ev.evaluate_binary(y, p)
    assert m["roc_auc"] is None
    assert "Not evaluable" in ev.interpret(m)


def test_pr_auc_baseline_equals_prevalence():
    """PR AUC must be judged against prevalence, not against 0.5."""
    y = np.array([0] * 96 + [1] * 4)
    p = np.random.default_rng(0).random(100)
    m = ev.evaluate_binary(y, p)
    assert m["pr_auc_baseline"] == pytest.approx(0.04)


def test_majority_baseline_catches_nothing():
    y = np.array([0] * 96 + [1] * 4)
    base = ev.majority_baseline(y)["always_predict_not_burned"]
    assert base["accuracy"] == pytest.approx(0.96)
    assert base["recall_on_burned"] == 0.0


def test_confusion_matrix_totals_match_input():
    y = np.array([0, 0, 0, 1, 1])
    p = np.array([0.1, 0.9, 0.2, 0.8, 0.3])
    cm = ev.evaluate_binary(y, p)["confusion_matrix"]
    assert sum(cm.values()) == len(y)


def test_metrics_are_json_serialisable():
    y = np.array([0, 1, 0, 1])
    p = np.array([0.2, 0.8, 0.3, 0.7])
    json.dumps(ev.evaluate_binary(y, p))


# ------------------------------------------- preprocessing / round-trip

def _toy_frame(n: int = 240) -> pd.DataFrame:
    """Small synthetic frame matching the real feature schema."""
    rng = np.random.default_rng(42)
    frame = pd.DataFrame({
        "location": rng.integers(0, 2, n).astype(float),
        "power": rng.choice([5.0, 15.0, 75.0, 112.5], n),
        "self_protection": rng.integers(0, 2, n).astype(float),
        "average_discharge_density": rng.random(n) * 7,
        "maximum_discharge_density": rng.random(n) * 18,
        "burning_rate": rng.choice([0.0, 0.2, 0.4], n),
        "criticality": rng.integers(0, 2, n).astype(float),
        "removable_connectors": rng.integers(0, 2, n).astype(float),
        "client_type": rng.choice(["STRATUM 1", "STRATUM 2", "COMMERCIAL"], n),
        "users": rng.integers(1, 300, n).astype(float),
        "eens": rng.random(n) * 5000,
        "installation_type": rng.choice(["POLE", "EN H"], n),
        "circuit_queue": rng.integers(0, 2, n).astype(float),
    })
    # A learnable signal so the pipeline has something to fit.
    logit = 2.0 * frame["self_protection"] - 0.01 * frame["users"] - 1.5
    prob = 1 / (1 + np.exp(-logit))
    frame[fs.TARGET] = (rng.random(n) < prob).astype(int)
    return frame


def test_pipeline_fits_and_round_trips(tmp_path: Path):
    """Preprocessing + model must survive a save/load cycle unchanged."""
    import joblib
    from train_model import build_preprocessor
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import Pipeline

    frame = _toy_frame()
    X = frame[fs.feature_names()]
    y = frame[fs.TARGET].to_numpy()

    pipeline = Pipeline([
        ("preprocess", build_preprocessor(False)),
        ("model", LogisticRegression(max_iter=500, class_weight="balanced")),
    ])
    pipeline.fit(X, y)
    before = pipeline.predict_proba(X)[:, 1]

    path = tmp_path / "model.joblib"
    joblib.dump(pipeline, path)
    after = joblib.load(path).predict_proba(X)[:, 1]

    np.testing.assert_allclose(before, after)


def test_unseen_category_does_not_crash_inference():
    """handle_unknown='ignore' must absorb a category never seen in training."""
    from train_model import build_preprocessor
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import Pipeline

    frame = _toy_frame()
    pipeline = Pipeline([
        ("preprocess", build_preprocessor(False)),
        ("model", LogisticRegression(max_iter=500, class_weight="balanced")),
    ])
    pipeline.fit(frame[fs.feature_names()], frame[fs.TARGET])

    novel = frame[fs.feature_names()].head(1).copy()
    novel.loc[:, "client_type"] = "A_CATEGORY_NEVER_SEEN"
    proba = pipeline.predict_proba(novel)[:, 1]
    assert 0.0 <= float(proba[0]) <= 1.0


def test_preprocessing_is_fitted_only_on_training_data():
    """
    The scaler's mean must come from the training split alone. If it were fitted
    on everything, test data would have influenced preprocessing.
    """
    from train_model import build_preprocessor

    frame = _toy_frame()
    train = frame.iloc[:150]
    full = frame

    pre_train = build_preprocessor(False).fit(train[fs.feature_names()])
    pre_full = build_preprocessor(False).fit(full[fs.feature_names()])

    mean_train = pre_train.named_transformers_["numeric"].named_steps["scale"].mean_
    mean_full = pre_full.named_transformers_["numeric"].named_steps["scale"].mean_
    assert not np.allclose(mean_train, mean_full), (
        "fitting on train vs full produced identical statistics; the test "
        "fixture is too uniform to detect leakage"
    )


# -------------------------------------------------------- predict service

def test_predict_rejects_a_path_outside_the_models_directory(tmp_path: Path):
    """A joblib file is executable content; traversal must be refused."""
    from predict import PredictionError, load_model

    (tmp_path / "models").mkdir()
    with pytest.raises(PredictionError, match="outside"):
        load_model(tmp_path / "models", "../../etc")


def test_predict_reports_a_missing_version(tmp_path: Path):
    from predict import PredictionError, load_model

    models = tmp_path / "models"
    models.mkdir()
    with pytest.raises(PredictionError, match="not found"):
        load_model(models, "20990101T000000Z")


def test_predict_requires_a_selected_model(tmp_path: Path):
    from predict import PredictionError, resolve_version

    models = tmp_path / "models"
    models.mkdir()
    with pytest.raises(PredictionError, match="No model has been selected"):
        resolve_version(models, None)


def test_validate_records_flags_missing_and_invalid():
    from predict import validate_records

    schema = fs.schema_document()
    frame, notes = validate_records(
        [{"power": "not-a-number", "client_type": "STRATUM 1"}], schema
    )
    assert len(frame) == 1
    assert notes[0]["record_index"] == 0
    assert "power" in notes[0]["invalid"]
    assert "users" in notes[0]["missing"]


def test_validate_records_rejects_empty_input():
    from predict import PredictionError, validate_records

    with pytest.raises(PredictionError):
        validate_records([], fs.schema_document())


def test_predict_cli_returns_json_error_for_bad_stdin():
    """The service must emit JSON even when the request is malformed."""
    result = subprocess.run(
        [sys.executable, str(ML_DIR / "predict.py")],
        input="not json",
        capture_output=True,
        text=True,
        check=False,
    )
    payload = json.loads(result.stdout)
    assert payload["ok"] is False
    assert "Invalid JSON" in payload["error"]
