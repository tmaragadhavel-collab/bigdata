"""
evaluate.py

Metrics for a binary classifier on an imbalanced problem.

The positive class is ~4% of the data, so accuracy is meaningless here - a
model that predicts "never burns" scores 96%. Every report therefore leads
with PR AUC and per-class recall, and always carries the majority-class
baseline next to the model so the comparison cannot be avoided.
"""

from __future__ import annotations

from typing import Any

import numpy as np
from sklearn.metrics import (
    average_precision_score,
    confusion_matrix,
    f1_score,
    precision_recall_curve,
    precision_score,
    recall_score,
    roc_auc_score,
)


def _safe(value: Any) -> Any:
    """numpy scalars are not JSON-serialisable; convert on the way out."""
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating,)):
        return float(value)
    if isinstance(value, np.ndarray):
        return value.tolist()
    return value


def evaluate_binary(
    y_true: np.ndarray,
    y_proba: np.ndarray,
    threshold: float = 0.5,
) -> dict[str, Any]:
    """
    Full metric set at a given decision threshold.

    `y_proba` is the probability of the positive class.
    """
    y_true = np.asarray(y_true).astype(int)
    y_proba = np.asarray(y_proba).astype(float)
    y_pred = (y_proba >= threshold).astype(int)

    positives = int((y_true == 1).sum())
    negatives = int((y_true == 0).sum())
    prevalence = positives / len(y_true) if len(y_true) else 0.0

    # ROC AUC is undefined with a single class present.
    roc_auc = (
        float(roc_auc_score(y_true, y_proba))
        if positives and negatives
        else None
    )
    pr_auc = (
        float(average_precision_score(y_true, y_proba))
        if positives and negatives
        else None
    )

    cm = confusion_matrix(y_true, y_pred, labels=[0, 1])
    tn, fp, fn, tp = (int(x) for x in cm.ravel())

    return {
        "threshold": threshold,
        "n": int(len(y_true)),
        "positives": positives,
        "negatives": negatives,
        "prevalence": prevalence,
        "roc_auc": roc_auc,
        "pr_auc": pr_auc,
        # A PR AUC only beats this if the model is doing something real.
        "pr_auc_baseline": prevalence,
        "precision": float(precision_score(y_true, y_pred, zero_division=0)),
        "recall": float(recall_score(y_true, y_pred, zero_division=0)),
        "f1": float(f1_score(y_true, y_pred, zero_division=0)),
        "confusion_matrix": {
            "true_negative": tn,
            "false_positive": fp,
            "false_negative": fn,
            "true_positive": tp,
        },
        "per_class": {
            "burned": {
                "support": positives,
                "precision": float(
                    precision_score(y_true, y_pred, pos_label=1, zero_division=0)
                ),
                "recall": float(
                    recall_score(y_true, y_pred, pos_label=1, zero_division=0)
                ),
                "f1": float(f1_score(y_true, y_pred, pos_label=1, zero_division=0)),
            },
            "not_burned": {
                "support": negatives,
                "precision": float(
                    precision_score(y_true, y_pred, pos_label=0, zero_division=0)
                ),
                "recall": float(
                    recall_score(y_true, y_pred, pos_label=0, zero_division=0)
                ),
                "f1": float(f1_score(y_true, y_pred, pos_label=0, zero_division=0)),
            },
        },
        "baselines": majority_baseline(y_true),
    }


def majority_baseline(y_true: np.ndarray) -> dict[str, Any]:
    """
    What you get for free by always predicting the majority class, plus the
    random-guess reference. Reported so a 96%-accurate model cannot be
    mistaken for a useful one.
    """
    y_true = np.asarray(y_true).astype(int)
    n = len(y_true)
    negatives = int((y_true == 0).sum())
    return {
        "always_predict_not_burned": {
            "accuracy": negatives / n if n else 0.0,
            "recall_on_burned": 0.0,
            "precision_on_burned": 0.0,
            "f1_on_burned": 0.0,
            "note": "Catches no failures at all. This is the bar to beat.",
        },
        "random_guess_roc_auc": 0.5,
    }


def best_threshold_by_f1(
    y_true: np.ndarray, y_proba: np.ndarray
) -> dict[str, Any]:
    """
    The threshold maximising F1 on the positive class.

    Reported as information only - it is computed on whichever split it is
    given, so using it as a tuned operating point on the test set would be
    optimistic. The training script computes it on validation data.
    """
    y_true = np.asarray(y_true).astype(int)
    if y_true.sum() == 0:
        return {"threshold": 0.5, "f1": 0.0, "note": "no positives present"}

    precision, recall, thresholds = precision_recall_curve(y_true, y_proba)
    # precision_recall_curve returns one more point than thresholds.
    f1 = np.divide(
        2 * precision[:-1] * recall[:-1],
        precision[:-1] + recall[:-1],
        out=np.zeros_like(precision[:-1]),
        where=(precision[:-1] + recall[:-1]) > 0,
    )
    if len(f1) == 0:
        return {"threshold": 0.5, "f1": 0.0, "note": "degenerate PR curve"}

    best = int(np.argmax(f1))
    return {
        "threshold": float(thresholds[best]),
        "f1": float(f1[best]),
        "precision": float(precision[best]),
        "recall": float(recall[best]),
    }


def interpret(metrics: dict[str, Any]) -> str:
    """
    A plain-language verdict. Deliberately blunt: a model that cannot beat
    prevalence should be described as useless, not as "promising".
    """
    roc = metrics.get("roc_auc")
    pr = metrics.get("pr_auc")
    base = metrics.get("pr_auc_baseline") or 0.0

    if roc is None:
        return "Not evaluable: only one class present in the test split."

    lift = (pr / base) if (pr and base) else 0.0

    if roc < 0.55:
        return (
            f"No useful discrimination (ROC AUC {roc:.3f}). The model is at or "
            "near chance; it should not be used to prioritise maintenance."
        )
    if roc < 0.65:
        return (
            f"Weak discrimination (ROC AUC {roc:.3f}, PR AUC {pr:.3f} vs "
            f"{base:.3f} baseline, {lift:.2f}x lift). Possibly better than "
            "nothing for coarse ranking, not for individual decisions."
        )
    if roc < 0.75:
        return (
            f"Moderate discrimination (ROC AUC {roc:.3f}, PR AUC {pr:.3f} vs "
            f"{base:.3f} baseline, {lift:.2f}x lift). Usable for ranking "
            "inspection priority; not a calibrated failure probability."
        )
    return (
        f"Good discrimination (ROC AUC {roc:.3f}, PR AUC {pr:.3f} vs "
        f"{base:.3f} baseline, {lift:.2f}x lift). Still a historical "
        "classifier, not a validated forecast of future failures."
    )
