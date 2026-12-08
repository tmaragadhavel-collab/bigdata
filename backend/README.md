# Transformer Ingestion Backend

CSV upload → MongoDB → PySpark → Parquet → HDFS → analytics API → existing dashboard.

This is a **real** pipeline. It was built and verified against the MongoDB and
Hadoop installation on this machine; nothing in the ingestion path is mocked.

---

## 1. Architecture, and why it is shaped this way

```
Browser (Vite, Windows :5173)
   │  multipart/form-data
   ▼
POST /api/datasets/upload        Express + TypeScript, Windows :5000
   │
   ├── CSV validation  (configurable schema, column mapping)
   ├── MongoDB insert  (canonical fields + ingestion metadata)   ◄── responds here (202)
   │
   └── background worker
         ├── stage batch  → backend/staging/<ingestion_id>.jsonl
         ├── spark-submit  (inside WSL, via wsl.exe)
         │     └── PySpark: clean → cast → risk score → aggregate
         ├── Parquet       → hdfs://localhost:9000/bigdata/transformer/parquet
         │                   mode=append, partitionBy(ingestion_date)
         └── analytics     → hdfs://.../analytics/{summary,risk,location,factors,top_risk}
                                   │
Dashboard ◄── GET /api/dashboard/* ◄┘
```

### Three environment facts that forced these choices

All three were **measured on this machine**, not assumed.

| Fact | Consequence |
|---|---|
| NameNode RPC is bound to `127.0.0.1:9000` **inside WSL** (`ss -ltnp` shows 9870/9864 on `0.0.0.0` but 9000 on loopback) | No Windows process can speak HDFS RPC. Every Spark/HDFS command runs **inside WSL** via `wsl.exe`. |
| `mongod` on Windows listens on `127.0.0.1:27017` only; a TCP probe from WSL to `172.24.240.1:27017` is **refused** | Spark cannot use the MongoDB Spark Connector. The backend stages the batch to a file instead (see below). |
| Windows sets `JAVA_HOME=C:\Program Files\Microsoft\jdk-17...` | That path is meaningless in Linux. It is scrubbed from the WSL environment and rejected by a config guard, or `spark-class` dies with `No such file or directory`. |

### The MongoDB → Spark handoff (a deliberate deviation)

The brief specifies the **MongoDB Spark Connector**. That is not usable here
without rebinding `mongod` to `0.0.0.0` and opening a firewall rule, i.e.
exposing the database on the network. That option was offered and declined, so
the handoff is a **staged file**:

```
Backend (Windows)  writes  backend/staging/<ingestion_id>.jsonl
Spark   (WSL)      reads   file:///mnt/c/.../backend/staging/<ingestion_id>.jsonl
```

MongoDB remains the system of record — the staged file is exported *from* the
documents just inserted, filtered by `ingestion_id`, so **incremental ingestion
is preserved**: Spark processes exactly one batch and never reprocesses history.

Switching to the real connector later changes only `sparkService.ts` and the
reader in `ingest_batch.py`. Nothing else depends on the handoff mechanism.

---

## 2. Setup

### 2.1 Prerequisites already present

- WSL2 Ubuntu with Hadoop 3.3.6 at `/usr/local/hadoop`, OpenJDK 11
- MongoDB 8.2 on Windows
- Node 22 on Windows

### 2.2 Installing Spark (done once, no sudo required)

WSL's system Python is **3.14**, which PySpark does not support, and `sudo`
needs a password here. Both are solved in userspace:

```bash
# inside WSL
curl -fsSL https://astral.sh/uv/install.sh | sh        # userspace package manager
~/.local/bin/uv python install 3.11                     # PySpark-compatible Python

cd ~
curl -fL -o spark-3.5.9-bin-hadoop3.tgz \
  https://dlcdn.apache.org/spark/spark-3.5.9/spark-3.5.9-bin-hadoop3.tgz
tar -xzf spark-3.5.9-bin-hadoop3.tgz
```

> Use `dlcdn.apache.org`, not `archive.apache.org` — measured here at
> **870 KB/s vs 65 KB/s**, i.e. 7 minutes instead of 1.5 hours.

### 2.3 Backend

```bash
cd backend
cp .env.example .env     # review the paths; defaults match this machine
npm install
npm run doctor           # probes MongoDB, WSL, HDFS, Spark, Java
```

`npm run doctor` must print **"All dependencies ready"** before an upload can
complete. It names the exact fix for anything that fails.

---

## 3. Running the whole system

Four terminals (or run the first two as services):

```bash
# 1. MongoDB  - Windows service, usually already running
#    check:  Get-Service MongoDB

# 2. Hadoop   - inside WSL
wsl -d Ubuntu
/usr/local/hadoop/sbin/start-dfs.sh
jps                      # expect NameNode, DataNode, SecondaryNameNode

# 3. Backend  - Windows
cd backend && npm run dev            # http://localhost:5000

# 4. Frontend - Windows
cd frontend && npm run dev           # http://localhost:5173
```

Then open <http://localhost:5173/upload>, choose a CSV, press **Upload**.

No `mongoexport`, no `hdfs dfs -put`. The upload path is fully programmatic.

---

## 4. Environment variables

Everything configurable lives in `backend/.env` (git-ignored). **No secret or
cluster address ever reaches the browser** — the frontend knows only
`VITE_BACKEND_URL`.

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `5000` | Backend port |
| `CORS_ORIGIN` | `http://localhost:5173` | Vite dev server |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017` | Evaluated on **Windows** |
| `MONGODB_DATABASE` | `TransformerData` | See note below |
| `MONGODB_COLLECTION` | `Transformer-Datasets` | |
| `MONGODB_JOBS_COLLECTION` | `ingestion_jobs` | |
| `HDFS_NAMENODE_URL` | `hdfs://localhost:9000` | Evaluated **inside WSL** |
| `HDFS_PARQUET_PATH` | `/bigdata/transformer/parquet` | |
| `HDFS_PROCESSED_PATH` | `/bigdata/transformer/processed` | |
| `HDFS_ANALYTICS_PATH` | `/bigdata/transformer/analytics` | |
| `SPARK_HOME` | `/home/<you>/spark-3.5.9-bin-hadoop3` | WSL path |
| `PYSPARK_PYTHON` | `.../cpython-3.11-.../bin/python3.11` | Must be 3.9–3.12 |
| `HADOOP_HOME` / `HADOOP_CONF_DIR` | `/usr/local/hadoop...` | WSL paths |
| `SPARK_MASTER` | `local[*]` | |
| `SPARK_JOB_TIMEOUT_MS` | `900000` | |
| `SPARK_ENABLED` | `true` | `false` = import to Mongo only |
| `DUPLICATE_STRATEGY` | `SKIP` | `SKIP` \| `ALLOW` \| `REPLACE` |
| `MAX_UPLOAD_BYTES` | `104857600` | 100 MB |

> **Database name correction.** The brief said `BigData-Project`. That database
> exists but is **empty**; the 15,873 documents are actually in
> **`TransformerData`** — consistent with the HDFS export filename
> `TransformerData.Transformer-Datasets.json`. The default was corrected.

Any WSL-side path is passed through a guard that **rejects Windows-style
values** (drive letter or backslash) and logs why, because the backend process
inherits Windows `JAVA_HOME`/`PATH`.

---

## 5. MongoDB schema

### `Transformer-Datasets` (one document per row)

```jsonc
{
  "_id": ObjectId,
  "dataset_id":    "ds_7b1c…",      // one per uploaded file
  "ingestion_id":  "ing_8d97…",     // one per upload; Spark filters on this
  "ingestion_date":"2026-10-06",    // partition key
  "uploaded_at":   ISODate,
  "record_hash":   "a1b2…",         // sha256 of the data fields, for duplicates
  "source_row":    42,              // 1-based CSV row, for error tracing

  "location": 1, "power": 112.5, "self_protection": 0,
  "average_discharge_density": 3.15, "maximum_discharge_density": 6.6,
  "burning_rate": 0, "criticality": 0, "removable_connectors": 1,
  "client_type": "STRATUM 2", "users": 94, "eens": 1822.5,
  "installation_type": "MACRO WITHOUT ANTI-FRAUD NET",
  "air_network": 1, "circuit_queue": 0, "network_length_km": 0.32362,
  "burned_transformers_2020": 0,

  "extra": { }                      // unmapped source columns, preserved
}
```

Indexes: `ingestion_id`, `ingestion_date`, `record_hash`.

> Legacy documents imported through Compass use the **original CSV headers** as
> field names and have no `ingestion_id`. The pipeline filters on
> `ingestion_id`, so they are ignored rather than corrupted. Use
> `spark/migrate_legacy.py` to bring them into Parquet.

### `ingestion_jobs`

States: `UPLOADED → VALIDATING → VALIDATED → MONGO_IMPORTING → MONGO_IMPORTED →
SPARK_PROCESSING → HDFS_WRITING → COMPLETED`, or `FAILED` at any point with the
error retained. Per-stage status is tracked separately
(`validation_status`, `mongo_status`, `spark_status`, `hdfs_status`).

---

## 6. API

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/datasets/upload` | multipart `file`, optional `datasetName`, `description`. Returns **202** immediately. |
| GET | `/api/ingestions` | Recent jobs |
| GET | `/api/ingestions/:id` | Full job incl. row errors |
| GET | `/api/ingestions/:id/status` | Small payload for polling |
| GET | `/api/ingestions/:id/logs` | Stage-tagged log lines |
| POST | `/api/ingestions/:id/retry` | Re-run the same `ingestion_id` |
| DELETE | `/api/ingestions/:id/records` | Drop that ingestion's Mongo rows |
| GET | `/api/dashboard/summary` | KPI aggregates |
| GET | `/api/dashboard/risk-distribution` | Counts + observed burn rate per level |
| GET | `/api/dashboard/location-analysis?dimension=` | `location` \| `client_type` \| `installation_type` |
| GET | `/api/dashboard/factor-analysis` | Correlations incl. vs `burned` |
| GET | `/api/dashboard/top-risk?limit=` | Highest-risk rows |
| GET | `/api/dashboard/failure-analysis` | Burn-rate breakdowns |
| GET | `/api/transformers?page=&pageSize=&ingestionId=&search=` | Paged records |
| GET | `/api/transformers/:id` | One document |
| GET | `/api/meta/dataset` / `/api/meta/partitions` | Counts; HDFS partitions |
| GET | `/api/health` | Probes Mongo, WSL, HDFS, Spark |

Upload response:

```json
{ "success": true, "ingestionId": "ing_ecd39b61564d48b6",
  "datasetName": "real_upload_200rows.csv", "rows": 200,
  "inserted": 200, "duplicates": 0, "failed": 0, "status": "MONGO_IMPORTED" }
```

Analytics responses carry a `source` field — `hdfs-parquet`, `mongodb` or
`none` — so the UI can state where numbers came from rather than implying a
cluster computed them.

---

## 7. HDFS layout

```
/bigdata/transformer/
├── raw/                                  ← your original export, NEVER touched
│   └── TransformerData.Transformer-Datasets.json
├── parquet/
│   └── ingestion_date=2026-10-06/
│       ├── part-00000-….snappy.parquet
│       └── _SUCCESS
├── processed/ingestion_date=…/
├── analytics/{summary,risk,location,factors,top_risk}/
└── checkpoints/ingestion/
```

Writes use `mode("append").partitionBy("ingestion_date")`. **No partition is
ever deleted automatically.** The one exception is a *retry of the same
`ingestion_id`*, which removes only that ingestion's own prior rows from its own
partition so a retry cannot double-write.

---

## 8. Risk score

Configurable weighted index, mirroring the dashboard's own configuration:

- **Likelihood** — burning rate 0.35, criticality 0.25, max discharge 0.20, avg discharge 0.10, self-protection 0.10
- **Impact** — EENS 0.50, users 0.30, power 0.20
- `risk_score = 100 × sqrt(likelihood × impact)`
- Levels: **0–30 LOW, 31–60 MEDIUM, 61–80 HIGH, 81–100 CRITICAL**

It is a transparent prioritisation index, **not a validated failure-prediction
model**, and no weight is fitted to the `burned` column.

---

## 9. Testing

```bash
cd backend
npm run doctor      # dependency probe
npm run test:e2e    # full pipeline against real Mongo + Spark + HDFS
```

The e2e suite covers the happy path, analytics served from Parquet, duplicate
upload, malformed CSV, missing required column, empty file, a bad numeric value,
and proof that legacy data survives. It deletes the MongoDB documents it creates
and leaves HDFS partitions alone (they are append-only by design).

---

## 10. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `spark-class: line 71: C:\Program Files\...\java: No such file` | Windows `JAVA_HOME` leaked into WSL | Already guarded; if you set `JAVA_HOME` in `.env`, use a POSIX path |
| `spark-submit not found` | `SPARK_HOME` wrong | Check §2.2, then `npm run doctor` |
| `PySpark-compatible Python not found` | WSL Python is 3.14 | `uv python install 3.11`, set `PYSPARK_PYTHON` |
| HDFS `Connection refused` | NameNode down | `/usr/local/hadoop/sbin/start-dfs.sh`; verify with `jps` |
| `NameNode is in SAFE MODE` | HDFS read-only | `hdfs dfsadmin -safemode leave` |
| Upload returns 413 | File over the limit | Raise `MAX_UPLOAD_BYTES` |
| Dashboard shows `source: mongodb` | Spark has not run yet | Normal before the first successful upload |
| Spark job times out | Large file | Raise `SPARK_JOB_TIMEOUT_MS` |

Every failed job keeps its error message; `GET /api/ingestions/:id` returns it
along with the first 50 rejected rows.

---

## 11. Optional: migrate the pre-existing 15,873 records

Not run automatically, and it deletes nothing:

```bash
# inside WSL
export SPARK_HOME=$HOME/spark-3.5.9-bin-hadoop3
export HADOOP_CONF_DIR=/usr/local/hadoop/etc/hadoop
export PYSPARK_PYTHON=$HOME/.local/share/uv/python/cpython-3.11-linux-x86_64-gnu/bin/python3.11
unset JAVA_HOME

$SPARK_HOME/bin/spark-submit \
  /mnt/c/Users/<you>/OneDrive/Desktop/BigData/backend/spark/migrate_legacy.py \
  --source hdfs://localhost:9000/bigdata/transformer/raw/TransformerData.Transformer-Datasets.json \
  --parquet-path hdfs://localhost:9000/bigdata/transformer/parquet \
  --analytics-path hdfs://localhost:9000/bigdata/transformer/analytics \
  --ingestion-date 2020-01-01
```

It maps the original headers to canonical names and appends to its own
`ingestion_date=2020-01-01` partition.
