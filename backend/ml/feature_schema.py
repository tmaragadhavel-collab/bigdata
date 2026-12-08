"""
feature_schema.py

The single definition of what the model is allowed to see.

Every column in the HDFS Parquet dataset is listed here with an explicit
INCLUDE or EXCLUDE decision and the reason for it. Nothing is selected because
it improved a test score; each decision is justified from the data or from what
the column means.

The decisions below were made after inspecting the real dataset
(15,873 rows, 629 positives). The evidence for each is recorded in `reason`
and reproduced in the training report.
"""

from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Literal

FeatureKind = Literal["numeric", "binary", "categorical"]
Decision = Literal["include", "exclude"]


@dataclass(frozen=True)
class ColumnSpec:
    """One column of the Parquet dataset and what we do with it."""

    name: str
    decision: Decision
    kind: FeatureKind | None
    reason: str
    #: Original CSV header, kept so the model can be traced back to the source.
    original: str | None = None


TARGET = "burned_transformers_2020"

#: Positive class = the transformer burned during 2020.
POSITIVE_LABEL = 1
NEGATIVE_LABEL = 0


COLUMNS: tuple[ColumnSpec, ...] = (
    # ----------------------------------------------------------- included
    ColumnSpec(
        "location", "include", "binary",
        "Binary site classification recorded in the source. Meaning is "
        "undocumented, so it is used as an opaque indicator and never "
        "interpreted as urban/rural.",
        "LOCATION",
    ),
    ColumnSpec(
        "power", "include", "numeric",
        "Nameplate rating (kVA). Known at install time, independent of the "
        "2020 outcome.",
        "POWER",
    ),
    ColumnSpec(
        "self_protection", "include", "binary",
        "Integrated self-protection flag. Strongest observed association with "
        "the target (r = +0.199) and an equipment property known in advance, "
        "so it is a legitimate predictor rather than leakage.",
        "SELF-PROTECTION",
    ),
    ColumnSpec(
        "average_discharge_density", "include", "numeric",
        "Average lightning density for the site. Environmental, not derived "
        "from the outcome.",
        "Average earth discharge density DDT [Rays/km^2-ano]",
    ),
    ColumnSpec(
        "maximum_discharge_density", "include", "numeric",
        "Peak lightning density for the site. Environmental, not derived from "
        "the outcome.",
        "Maximum ground discharge density DDT [Rays/km^2-ano]",
    ),
    ColumnSpec(
        "burning_rate", "include", "numeric",
        "INVESTIGATED FOR LEAKAGE AND CLEARED. The concern was that a "
        "'failures/year' rate might be computed over a window including 2020, "
        "which would encode the target. The data says otherwise: observed burn "
        "rate is essentially flat across its values "
        "(0.0 -> 3.81%, 0.2 -> 4.06%, 0.4 -> 5.37%, 0.6 -> 4.21%, "
        "0.8 -> 4.94%, 1.0 -> 9.52%, 1.2/1.4/1.6 -> 0%), overall r = +0.015. "
        "A column derived from the 2020 outcome could not look like this - "
        "non-zero values would burn at or near 100%. Retained.",
        "Burning rate [Failures/year]",
    ),
    ColumnSpec(
        "criticality", "include", "binary",
        "Criticality flag from a prior ceramics-level study, i.e. an "
        "assessment made BEFORE the outcome period.",
        "Criticality according to previous study for ceramics level",
    ),
    ColumnSpec(
        "removable_connectors", "include", "binary",
        "Physical equipment property, known in advance.",
        "Removable connectors",
    ),
    ColumnSpec(
        "client_type", "include", "categorical",
        "Customer class. Varies materially in observed burn rate "
        "(STRATUM 1 4.50% vs STRATUM 3 0.23%), and is an attribute of the "
        "connection, not of the failure.",
        "Type of clients",
    ),
    ColumnSpec(
        "users", "include", "numeric",
        "Customers supplied. Load proxy, known in advance.",
        "Number of users",
    ),
    ColumnSpec(
        "eens", "include", "numeric",
        "Expected Energy Not Supplied (kWh). A planning estimate of "
        "consequence, not a record of what happened in 2020.",
        "Electric power not supplied EENS [kWh]",
    ),
    ColumnSpec(
        "installation_type", "include", "categorical",
        "Mounting arrangement. Strong spread in observed burn rate "
        "(EN H 14.5%, OTROS 21.4% vs POLE 3.9%), and an install-time property.",
        "Type of installation",
    ),
    ColumnSpec(
        "circuit_queue", "include", "binary",
        "Position at the tail of the circuit. Network topology, known in "
        "advance.",
        "Circuit Queue",
    ),

    # ----------------------------------------------------------- excluded
    ColumnSpec(
        TARGET, "exclude", None,
        "This is the prediction target.",
        "Burned transformers 2020",
    ),
    ColumnSpec(
        "risk_score", "exclude", None,
        "LEAKAGE BY CIRCULARITY. Computed by this project's own analytical "
        "scorer from burning_rate, criticality, the discharge densities, "
        "self_protection, eens, users and power - all of which are already "
        "features. Including it would feed the model a deterministic function "
        "of its own inputs and inflate apparent performance.",
    ),
    ColumnSpec(
        "risk_level", "exclude", None,
        "Bucketed risk_score. Same circularity.",
    ),
    ColumnSpec(
        "likelihood_score", "exclude", None,
        "Sub-score of risk_score. Same circularity.",
    ),
    ColumnSpec(
        "impact_score", "exclude", None,
        "Sub-score of risk_score. Same circularity.",
    ),
    ColumnSpec(
        "air_network", "exclude", None,
        "NEAR-ZERO VARIANCE. 99.8% of rows are 1. The ~32-row minority is "
        "entirely non-burned, which a tree will happily treat as a perfect "
        "rule; that is an artifact of a tiny group, not a signal. Excluded to "
        "avoid a spurious split.",
        "Air network",
    ),
    ColumnSpec(
        "network_length_km", "exclude", None,
        "DATA QUALITY. About a third of values exceed 1,000 km (up to "
        "717,125), which is physically impossible and looks like a "
        "decimal-separator artifact. The correct values cannot be recovered "
        "without the source system, and training on a systematically corrupted "
        "column risks learning the data-entry pattern rather than physics. "
        "Set ML_INCLUDE_KM_LT=true to override and include it.",
        "km of network LT:",
    ),
    ColumnSpec(
        "km_lt_suspect", "exclude", None,
        "Derived flag (network_length_km > 1000). Redundant with the excluded "
        "column and would reintroduce the same artifact as an indicator.",
    ),
    ColumnSpec(
        "ingestion_id", "exclude", None,
        "Ingestion metadata. Identifies the upload batch, not the transformer.",
    ),
    ColumnSpec(
        "ingestion_date", "exclude", None,
        "Ingestion metadata (partition key). Reflects when data was loaded, "
        "which is information unavailable at prediction time and unrelated to "
        "the asset.",
    ),
    ColumnSpec(
        "processed_at", "exclude", None,
        "Ingestion metadata: the Spark processing timestamp.",
    ),
    ColumnSpec(
        "source_row", "exclude", None,
        "Row index from the source file, and 100% null in the current dataset. "
        "An arbitrary identifier carries no physical meaning and can act as a "
        "proxy for file ordering.",
    ),
)


def _by_decision(decision: Decision) -> tuple[ColumnSpec, ...]:
    return tuple(c for c in COLUMNS if c.decision == decision)


def included(include_km_lt: bool = False) -> tuple[ColumnSpec, ...]:
    """Feature columns, optionally re-enabling the suspect km column."""
    specs = list(_by_decision("include"))
    if include_km_lt:
        specs.append(
            ColumnSpec(
                "network_length_km", "include", "numeric",
                "Included via ML_INCLUDE_KM_LT override despite the known "
                "decimal-separator corruption.",
            )
        )
    return tuple(specs)


def excluded() -> tuple[ColumnSpec, ...]:
    return _by_decision("exclude")


def feature_names(include_km_lt: bool = False) -> list[str]:
    return [c.name for c in included(include_km_lt)]


def numeric_features(include_km_lt: bool = False) -> list[str]:
    return [c.name for c in included(include_km_lt) if c.kind in ("numeric", "binary")]


def categorical_features(include_km_lt: bool = False) -> list[str]:
    return [c.name for c in included(include_km_lt) if c.kind == "categorical"]


def schema_document(include_km_lt: bool = False) -> dict:
    """Serialisable record of the decisions, saved next to each model."""
    return {
        "target": TARGET,
        "positive_label": POSITIVE_LABEL,
        "negative_label": NEGATIVE_LABEL,
        "include_km_lt_override": include_km_lt,
        "features": [asdict(c) for c in included(include_km_lt)],
        "excluded": [asdict(c) for c in excluded()],
        "numeric_features": numeric_features(include_km_lt),
        "categorical_features": categorical_features(include_km_lt),
    }
