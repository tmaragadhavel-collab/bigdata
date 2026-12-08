# Predictive Maintenance and Risk Analytics of Power Transformers

A Big Data pipeline and operations dashboard. CSV upload → MongoDB → PySpark →
Parquet in HDFS → analytics API → dashboard.

The dashboard is **Hadoop-only**. There is no local data file and no offline
fallback: every figure on screen is read from Parquet in HDFS, and risk scores
are computed by PySpark during ingestion rather than in the browser.

---

## Layout

```
BigData/
├── frontend/          React 18 + TypeScript + Vite dashboard
│   ├── src/
│   │   ├── components/   layout, charts, filters, tables, simulated panel
│   │   ├── pages/        dashboard, transformers, risk, factors, locations,
│   │   │                 alerts, dataset explorer, pipeline, system info, upload
│   │   ├── services/     provider interface, Hadoop provider, api, analytics
│   │   ├── hooks/        TanStack Query hooks, filters context, theme
│   │   ├── utils/        risk config/calculator, stats, formatters, chart theme
│   │   └── tests/        Vitest (97 tests)
│   └── .env              VITE_BACKEND_URL only
│
└── backend/           Express + TypeScript ingestion & analytics API
    ├── ml/               ML pipeline (Python)
    │   ├── feature_schema.py   include/exclude decision for every column
    │   ├── data_loader.py      PySpark read from HDFS + validation
    │   ├── train_model.py      training entry point (spark-submit)
    │   ├── evaluate.py         imbalance-aware metrics
    │   ├── predict.py          inference service
    │   └── tests/              24 unit tests
    ├── models/           versioned artifacts (gitignored)
    ├── src/
    │   ├── routes/       all /api endpoints
    │   ├── services/     csv validation, mongo, ingestion, spark, hdfs,
    │   │                 analytics, dataset (serving copy)
    │   ├── schema/       configurable column mapping
    │   ├── models/       ingestion job + document types
    │   └── tests/        doctor (dependency probe), e2e (real pipeline)
    ├── spark/            ingest_batch.py, migrate_legacy.py
    ├── scripts/          prepare_data.py (optional CSV pre-processing)
    └── .env              Mongo/HDFS/Spark configuration (never committed)
```

---

## Running it

Four things must be up. Start them in this order.

```bash
# 1. MongoDB (Windows service) - usually already running
#    check:  Get-Service MongoDB

# 2. Hadoop, inside WSL. Keep this terminal OPEN.
wsl -d Ubuntu
unset JAVA_HOME                       # Windows JAVA_HOME is not a Linux path
/usr/local/hadoop/sbin/start-dfs.sh
jps                                   # expect NameNode, DataNode, SecondaryNameNode

# 3. Backend
cd backend && npm install && npm run dev        # http://localhost:5000

# 4. Frontend
cd frontend && npm install && npm run dev       # http://localhost:5173
```

> **Keep the WSL terminal open.** Hadoop daemons started from a short-lived WSL
> session are killed with `SIGHUP` when it closes. If HDFS keeps dying, that is
> why. The permanent fix is enabling systemd in WSL (`/etc/wsl.conf` →
> `[boot]\nsystemd=true`, then `wsl --shutdown`), which requires sudo.

Check everything at once:

```bash
cd backend && npm run doctor
```

It probes MongoDB, WSL, HDFS, Spark and Java, and prints the exact fix for
anything that fails.

---

## Getting data in

The dashboard shows nothing until HDFS has data. Two ways:

**Upload a CSV** — open <http://localhost:5173/upload>, pick a file, press
Upload. The backend validates it, imports to MongoDB, then PySpark scores it and
writes a new `ingestion_date=YYYY-MM-DD` Parquet partition. Progress is
stage-based and live.

**Migrate an existing MongoDB export already in HDFS** — one-off, never
automatic:

```bash
# inside WSL
unset JAVA_HOME
export SPARK_HOME=$HOME/spark-3.5.9-bin-hadoop3
export HADOOP_CONF_DIR=/usr/local/hadoop/etc/hadoop
export PYSPARK_PYTHON=$HOME/.local/share/uv/python/cpython-3.11-linux-x86_64-gnu/bin/python3.11

cd /mnt/c/Users/<you>/OneDrive/Desktop/BigData/backend/spark
$SPARK_HOME/bin/spark-submit migrate_legacy.py \
  --source hdfs://localhost:9000/bigdata/transformer/raw/TransformerData.Transformer-Datasets.json \
  --parquet-path hdfs://localhost:9000/bigdata/transformer/parquet \
  --analytics-path hdfs://localhost:9000/bigdata/transformer/analytics \
  --ingestion-date 2020-01-01
```

To rebuild only the derived views from Parquet already in HDFS (after a schema
change), add `--analytics-only` and drop `--source`.

---

## How the dashboard gets its data

```
HDFS Parquet  (source of truth, partitioned by ingestion_date)
    │   PySpark writes a single-partition JSON serving copy after each ingestion
    ▼
hdfs://.../analytics/rows
    │   backend pulls it with `hdfs dfs -getmerge` and caches it
    ▼
GET /api/dataset/rows
    │
    ▼
HadoopTransformerDataProvider → hooks → components
```

**Risk is the model's output.** The formula-based Analytical Risk Score has
been removed entirely. `ml/score_dataset.py` applies the trained classifier to
every row and writes `ml_probability`, `ml_risk_score` (probability x 100) and
`ml_risk_level`, plus every aggregate under `analytics/`. Ingestion no longer
scores anything, so a freshly uploaded batch has no risk until scoring runs -
the backend triggers it automatically when a model exists.

Risk bands over the probability: **LOW <= 20, MEDIUM <= 45, HIGH <= 70,
CRITICAL > 70**. Chosen from the observed distribution (min 1.3, median 28.9,
max 93.0) so every band is populated. They are reporting bands, not calibrated
risk tiers.

Rows carry `in_training_split`, because most were in the model's training data
and their score is an in-sample fit. Headline model quality is always quoted
from the held-out test metrics in `metrics.json`, never recomputed from the
scored dataset.

**Shaped in the browser:** filtering, sorting, paging, bucketing, correlations
and the capped scatter samples — through the same pure functions that are unit
tested. Every provider method already takes a `TransformerFilters` object, so
any one of those can be pushed into Hive/Spark later without touching the UI.

The transformer detail page explains a single prediction by **occlusion**: each
feature's value is swapped for the fleet-typical one and the row is re-scored,
so the bar is the real change in predicted probability. These are not Shapley
values - interactions are attributed to whichever feature is occluded, so the
bars do not sum exactly to the prediction, and the panel says so.

---

## Machine learning pipeline

A real classifier trained on the HDFS Parquet dataset, not a demo.

```
HDFS Parquet --PySpark--> pandas --sklearn Pipeline--> backend/models/<version>/
                                                        model.joblib
                                                        metrics.json
                                                        feature_schema.json
                                                        model_metadata.json
```

### Prerequisites

PySpark does not support Python 3.13+, and WSL's system Python is 3.14, so the
ML stack lives in its own 3.11 virtualenv:

```bash
# inside WSL, no sudo needed
curl -fsSL https://astral.sh/uv/install.sh | sh
~/.local/bin/uv python install 3.11
~/.local/bin/uv venv --python 3.11 ~/.venvs/transformer-ml
~/.local/bin/uv pip install --python ~/.venvs/transformer-ml/bin/python   -r backend/ml/requirements.txt
```

Versions in use: Python 3.11.17, scikit-learn 1.5.2, pandas 2.2.3,
numpy 2.1.3, Spark 3.5.9, Hadoop 3.3.6, OpenJDK 11.

### Training source

Resolved in this order, and it is always HDFS — never MongoDB, never a local file:

1. `--source` argument
2. `ML_TRAINING_SOURCE` in `backend/.env`
3. `${HDFS_NAMENODE_URL}${HDFS_PARQUET_PATH}` (the default:
   `hdfs://localhost:9000/bigdata/transformer/parquet`)

If HDFS is unreachable or the dataset is missing, training fails with an
actionable message rather than falling back to anything.

### Running training

From the dashboard: **ML Training → Start Training**.

From the shell:

```bash
curl -X POST http://localhost:5000/api/ml/train -H 'Content-Type: application/json' -d '{}'
curl http://localhost:5000/api/ml/status
```

Directly, bypassing the API:

```bash
# inside WSL
unset JAVA_HOME
export SPARK_HOME=$HOME/spark-3.5.9-bin-hadoop3
export HADOOP_CONF_DIR=/usr/local/hadoop/etc/hadoop
export PYSPARK_PYTHON=$HOME/.venvs/transformer-ml/bin/python
export PYSPARK_DRIVER_PYTHON=$PYSPARK_PYTHON

$SPARK_HOME/bin/spark-submit   /mnt/c/.../BigData/backend/ml/train_model.py   --models-dir /mnt/c/.../BigData/backend/models
```

### Inspecting metrics and running inference

```bash
curl http://localhost:5000/api/ml/metrics   | python -m json.tool
curl http://localhost:5000/api/ml/models    | python -m json.tool

curl -X POST http://localhost:5000/api/ml/predict   -H 'Content-Type: application/json'   -d '{"records":[{"location":0,"power":15,"self_protection":1,
       "average_discharge_density":4.2,"maximum_discharge_density":9.1,
       "burning_rate":0.4,"criticality":1,"removable_connectors":0,
       "client_type":"STRATUM 1","users":13,"eens":400,
       "installation_type":"EN H","circuit_queue":1}]}'
```

Artifacts live in `backend/models/<version>/`, with `backend/models/SELECTED`
naming the active version. They are gitignored — `model.joblib` is ~5.8 MB.

### Target and leakage

Target: `burned_transformers_2020`, validated as strictly binary with both
classes present. Training stops rather than guessing if it finds anything else.

**`burning_rate` was the main leakage suspect and was cleared empirically.**
Observed burn rate across its values is essentially flat (0.0 → 3.81%,
0.2 → 4.06%, 0.4 → 5.37%, 0.6 → 4.21%, 0.8 → 4.94%, 1.0 → 9.52%,
1.2/1.4/1.6 → 0%; overall r = +0.015). A column computed from the 2020 outcome
could not look like that — non-zero values would burn at nearly 100%. Retained.

**Excluded as circular:** `risk_score`, `risk_level`, `likelihood_score`,
`impact_score`. These are produced by this project's own analytical scorer from
the same features, so feeding them back would inflate performance.

**Also excluded:** ingestion metadata (`ingestion_id`, `ingestion_date`,
`processed_at`, `source_row` — the last is 100% null), `air_network`
(99.8% constant, with a spurious pure split on ~32 rows), `network_length_km`
(~34% of values physically impossible; set `ML_INCLUDE_KM_LT=true` to override)
and `km_lt_suspect` (derived from it).

Every decision with its reason is in `backend/ml/feature_schema.py`, saved with
each model, and shown on the ML Training page.

### Evaluation discipline

- Stratified train/test split (75/25), seed 42, test set touched exactly once
- Preprocessing fitted inside the Pipeline on the training split only
- Model chosen by cross-validated PR AUC on the training split, never by test score
- `class_weight='balanced'` for the ~4% positive rate — **no resampling**, so no
  rows are fabricated
- 1,032 exact duplicate rows removed *before* splitting, so an identical row
  cannot appear in both train and test

### Scoring the dataset

Scoring runs automatically after training and after an ingestion. To re-run it:

```bash
curl -X POST http://localhost:5000/api/ml/score
```

### Scoring the dataset

Scoring runs automatically after training and after an ingestion. To re-run it:

```bash
curl -X POST http://localhost:5000/api/ml/score
```

### Known limitations

- Historical binary classification of a 2020 outcome. It does **not** predict
  *when* a transformer will fail.
- No timestamps and no sensor readings exist, so no temporal validation is
  possible; the split is random, not chronological.
- Probabilities are **not calibrated** and must not be read as true failure
  probabilities.
- One year, one fleet. Transfer to another fleet or period is unproven.

### Troubleshooting

| Symptom | Fix |
|---|---|
| `HDFS is not available` on Start Training | `start-dfs.sh` in WSL; `jps` must list NameNode |
| `ML Python environment is not ready` | Recreate the venv (see Prerequisites) |
| `spark-class: ... C:\Program Files\...\java: No such file` | Windows `JAVA_HOME` leaked into WSL; already guarded, but check `backend/.env` uses a POSIX path |
| Training job rejected with 409 | One job runs at a time; poll `/api/ml/status` |
| `No trained model is available yet` from `/api/ml/predict` | Train one first |


---

## Honesty statements

These hold throughout the UI and are listed in full on the System Info page.

- The dataset is a **historical 2020 record with no timestamps and no sensor
  fields**. No trend over time is drawn anywhere, because none can be.
- Risk is the **trained model's predicted probability** for the historical
  "burned during 2020" label. It is **not calibrated** and is **not a forecast
  of future failure**.
- Held-out performance: **ROC AUC 0.714, PR AUC 0.199** against a 0.042
  prevalence baseline (4.8x lift). At the 0.5 threshold it still misses 96 of
  155 real failures in the test split, which the ML page shows explicitly.
- The previous formula-based score scored **ROC AUC 0.41** - worse than chance,
  and inverted. That is why it was removed rather than kept alongside the model.
- **Self-protected units burned ~6× more often** than unprotected ones, the
  opposite of the engineering assumption the score encodes. Factor Analysis
  shows both rates side by side.
- `km of network LT` has a known data-quality fault (a third of values exceed
  1,000 km). Values are kept, flagged, and excluded from the score.
- `Air network` is ~99.8% constant and is excluded from the score.
- `LOCATION` is binary with undocumented meaning and is never interpreted as
  urban/rural.
- The dataset has no ID column; IDs are row-order.
- The only synthetic data in the app is the **clearly labelled simulated sensor
  panel** on the detail page.

---

## Verification

```bash
cd frontend && npm run typecheck && npm run lint && npm test && npm run build
cd backend  && npm run typecheck && npm run doctor && npm run test:e2e

# ML unit tests (inside WSL, no Spark or HDFS required)
~/.venvs/transformer-ml/bin/python -m pytest backend/ml/tests -v
```

`npm run test:e2e` exercises the real pipeline — real MongoDB, real
`spark-submit`, real HDFS — covering the happy path, duplicate upload, malformed
CSV, missing columns, empty file, bad numeric values, and proof that existing
data survives. It cleans up the MongoDB documents it creates.
