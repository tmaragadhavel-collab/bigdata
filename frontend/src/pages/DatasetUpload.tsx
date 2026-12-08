/**
 * pages/DatasetUpload.tsx
 *
 * CSV upload + live ingestion status.
 *
 * Progress is STAGE-BASED, never a fake animated percentage: the bar reflects
 * the job's actual position in the pipeline, reported by the backend. If a
 * stage cannot report real progress, it simply shows as running.
 *
 * The page never talks to MongoDB, Spark or HDFS - only to the backend's REST
 * API - and no credentials or cluster addresses exist in this bundle.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Database,
  FileUp,
  HardDrive,
  Loader2,
  RefreshCw,
  Server,
  XCircle,
} from 'lucide-react';

import {
  ApiError,
  STAGE_LABELS,
  backendBaseUrl,
  fetchHealth,
  fetchIngestion,
  fetchIngestionStatus,
  fetchIngestions,
  fetchPartitions,
  retryIngestion,
  uploadDataset,
  type HealthPayload,
  type IngestionJobPayload,
  type IngestionStatusPayload,
  type PartitionPayload,
  type StageStatus,
} from '@/services/ingestionApi';
import { Panel, Tag } from '@/components/common';
import { formatInt } from '@/utils/formatters';

const POLL_MS = 1500;
const TERMINAL = new Set(['COMPLETED', 'FAILED']);

function StageRow({
  label,
  status,
  detail,
}: {
  label: string;
  status: StageStatus;
  detail?: string;
}): JSX.Element {
  const icon =
    status === 'COMPLETED' ? (
      <CheckCircle2 size={14} style={{ color: 'var(--risk-low)' }} aria-hidden />
    ) : status === 'FAILED' ? (
      <XCircle size={14} style={{ color: 'var(--risk-critical)' }} aria-hidden />
    ) : status === 'RUNNING' ? (
      <Loader2 size={14} className="animate-spin" style={{ color: 'var(--accent)' }} aria-hidden />
    ) : (
      <CircleDashed size={14} style={{ color: 'var(--ink-faint)' }} aria-hidden />
    );

  return (
    <li className="flex items-center gap-2 text-[11px]">
      {icon}
      <span style={{ color: status === 'PENDING' ? 'var(--ink-faint)' : 'var(--ink)' }}>
        {label}
      </span>
      {detail !== undefined && (
        <span className="numeral ml-auto" style={{ color: 'var(--ink-faint)' }}>
          {detail}
        </span>
      )}
      {status === 'SKIPPED' && <Tag tone="warn">skipped</Tag>}
    </li>
  );
}

function HealthStrip({ health }: { health: HealthPayload | null }): JSX.Element | null {
  if (health === null) return null;
  const rows = [
    { label: 'MongoDB', ok: health.mongodb.ok, detail: health.mongodb.database, icon: Database },
    { label: 'WSL', ok: health.wsl.ok, detail: health.wsl.distro, icon: Server },
    { label: 'HDFS', ok: health.hdfs.ok, detail: health.hdfs.namenode, icon: HardDrive },
    { label: 'Spark', ok: health.spark.ok, detail: health.spark.ok ? 'ready' : 'unavailable', icon: Server },
  ];

  return (
    <div className="flex flex-wrap gap-3">
      {rows.map((row) => (
        <span
          key={row.label}
          className="flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[10px]"
          style={{
            borderColor: row.ok ? 'var(--edge-strong)' : 'var(--risk-critical)',
            color: row.ok ? 'var(--ink-dim)' : 'var(--risk-critical)',
          }}
          title={row.label === 'Spark' ? health.spark.detail : row.detail}
        >
          <span
            className="led"
            style={{
              backgroundColor: row.ok ? 'var(--risk-low)' : 'var(--risk-critical)',
              color: row.ok ? 'var(--risk-low)' : 'var(--risk-critical)',
            }}
            aria-hidden
          />
          {row.label}
          <span className="numeral" style={{ color: 'var(--ink-faint)' }}>
            {row.detail}
          </span>
        </span>
      ))}
    </div>
  );
}

export default function DatasetUploadPage(): JSX.Element {
  const [file, setFile] = useState<File | null>(null);
  const [datasetName, setDatasetName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{ message: string; details: readonly string[] } | null>(null);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [status, setStatus] = useState<IngestionStatusPayload | null>(null);
  const [job, setJob] = useState<IngestionJobPayload | null>(null);
  const [history, setHistory] = useState<IngestionJobPayload[]>([]);
  const [partitions, setPartitions] = useState<PartitionPayload[]>([]);
  const [health, setHealth] = useState<HealthPayload | null>(null);

  const pollRef = useRef<number | null>(null);

  const refreshSidePanels = useCallback(() => {
    void fetchIngestions(10).then(setHistory).catch(() => undefined);
    void fetchPartitions().then(setPartitions).catch(() => undefined);
  }, []);

  useEffect(() => {
    void fetchHealth()
      .then(setHealth)
      .catch(() => setHealth(null));
    refreshSidePanels();
  }, [refreshSidePanels]);

  /** Poll one ingestion until it reaches a terminal state. */
  useEffect(() => {
    if (activeId === null) return undefined;

    const tick = async (): Promise<void> => {
      try {
        const next = await fetchIngestionStatus(activeId);
        setStatus(next);
        if (TERMINAL.has(next.status)) {
          if (pollRef.current !== null) window.clearInterval(pollRef.current);
          pollRef.current = null;
          setJob(await fetchIngestion(activeId));
          refreshSidePanels();
          // The dashboard reads from the backend analytics layer, which the
          // backend re-reads once the job completes. Nothing to restart.
        }
      } catch {
        // Transient poll failure is not fatal; the next tick retries.
      }
    };

    void tick();
    pollRef.current = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [activeId, refreshSidePanels]);

  const onSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (file === null) return;

    setSubmitting(true);
    setError(null);
    setJob(null);
    setStatus(null);

    try {
      const accepted = await uploadDataset(file, { datasetName, description });
      setActiveId(accepted.ingestionId);
    } catch (caught) {
      if (caught instanceof ApiError) {
        setError({ message: caught.message, details: caught.details });
      } else {
        setError({
          message: caught instanceof Error ? caught.message : String(caught),
          details: [],
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const onRetry = async (): Promise<void> => {
    if (activeId === null) return;
    try {
      await retryIngestion(activeId);
      setJob(null);
      setStatus(null);
      // Re-arm the poller by nudging the effect.
      const id = activeId;
      setActiveId(null);
      window.setTimeout(() => setActiveId(id), 50);
    } catch (caught) {
      setError({
        message: caught instanceof Error ? caught.message : String(caught),
        details: [],
      });
    }
  };

  const failed = status?.status === 'FAILED';
  const done = status?.status === 'COMPLETED';

  return (
    <div className="space-y-4">
      <Panel
        label="Dataset Upload"
        note={`CSV -> MongoDB -> PySpark -> Parquet on HDFS. Backend: ${backendBaseUrl()}`}
        actions={
          <button
            type="button"
            onClick={() => void fetchHealth().then(setHealth).catch(() => setHealth(null))}
            className="flex items-center gap-1 rounded-sm border px-2 py-1 text-[10px]"
            style={{ borderColor: 'var(--edge-strong)' }}
          >
            <RefreshCw size={11} aria-hidden />
            Re-check
          </button>
        }
      >
        <div className="space-y-3">
          <HealthStrip health={health} />

          {health !== null && !health.spark.ok && (
            <p
              className="flex items-start gap-1.5 text-[11px]"
              style={{ color: 'var(--accent-warm)' }}
            >
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
              <span>
                Spark is unavailable, so the HDFS/Parquet stage will fail. Rows will still be
                validated and imported into MongoDB. Detail: {health.spark.detail}
              </span>
            </p>
          )}

          <form onSubmit={(e) => void onSubmit(e)} className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
            <label className="flex flex-col gap-1">
              <span className="micro-label">CSV file</span>
              <input
                type="file"
                accept=".csv,text/csv"
                required
                onChange={(e) => {
                  const picked = e.target.files?.[0] ?? null;
                  setFile(picked);
                  if (picked !== null && datasetName === '') setDatasetName(picked.name);
                }}
                className="rounded-sm border bg-transparent px-2 py-1.5 text-[11px] file:mr-2 file:rounded-sm file:border-0 file:px-2 file:py-1 file:text-[11px]"
                style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="micro-label">Dataset name (optional)</span>
              <input
                value={datasetName}
                onChange={(e) => setDatasetName(e.target.value)}
                placeholder="Dataset_Year_2020.csv"
                className="rounded-sm border bg-transparent px-2 py-1.5 font-mono text-[11px]"
                style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
              />
            </label>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={file === null || submitting}
                className="flex items-center gap-1.5 rounded-sm px-3 py-2 text-[11px] font-medium disabled:opacity-40"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
              >
                {submitting ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden />
                ) : (
                  <FileUp size={13} aria-hidden />
                )}
                Upload
              </button>
            </div>

            <label className="flex flex-col gap-1 md:col-span-3">
              <span className="micro-label">Description (optional)</span>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What this dataset is, where it came from"
                className="rounded-sm border bg-transparent px-2 py-1.5 text-[11px]"
                style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
              />
            </label>
          </form>

          {error !== null && (
            <div
              role="alert"
              className="rounded-sm border p-3"
              style={{ borderColor: 'var(--risk-critical)' }}
            >
              <p className="flex items-center gap-2 text-[11px] font-semibold">
                <XCircle size={13} style={{ color: 'var(--risk-critical)' }} aria-hidden />
                Upload rejected
              </p>
              <p className="mt-1 text-[11px]" style={{ color: 'var(--ink-dim)' }}>
                {error.message}
              </p>
              {error.details.length > 0 && (
                <ul className="mt-1 space-y-0.5">
                  {error.details.slice(0, 10).map((detail) => (
                    <li key={detail} className="numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
                      · {detail}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </Panel>

      {status !== null && (
        <Panel
          label={`Ingestion ${status.ingestionId}`}
          note="Progress is stage-based, reported by the backend - not an animated estimate."
          actions={
            failed ? (
              <button
                type="button"
                onClick={() => void onRetry()}
                className="flex items-center gap-1 rounded-sm border px-2 py-1 text-[10px]"
                style={{ borderColor: 'var(--accent-warm)', color: 'var(--accent-warm)' }}
              >
                <RefreshCw size={11} aria-hidden />
                Retry
              </button>
            ) : undefined
          }
        >
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-baseline justify-between text-[11px]">
                <span>{STAGE_LABELS[status.status]}</span>
                <span className="numeral" style={{ color: 'var(--ink-faint)' }}>
                  {status.progress}%
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-sm"
                style={{ backgroundColor: 'var(--panel-alt)' }}
                role="progressbar"
                aria-valuenow={status.progress}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Ingestion progress"
              >
                <div
                  className="h-full rounded-sm transition-all duration-500"
                  style={{
                    width: `${status.progress}%`,
                    backgroundColor: failed ? 'var(--risk-critical)' : 'var(--accent)',
                  }}
                />
              </div>
            </div>

            <ul className="space-y-1.5">
              <StageRow
                label="Validation"
                status={status.stages.validation}
                detail={status.rows > 0 ? `${formatInt(status.rows)} rows` : undefined}
              />
              <StageRow
                label="MongoDB import"
                status={status.stages.mongodb}
                detail={
                  status.mongoInserted > 0 ? `${formatInt(status.mongoInserted)} inserted` : undefined
                }
              />
              <StageRow
                label="PySpark processing"
                status={status.stages.spark}
                detail={
                  status.sparkRowsProcessed !== null
                    ? `${formatInt(status.sparkRowsProcessed)} processed`
                    : undefined
                }
              />
              <StageRow
                label="HDFS / Parquet write"
                status={status.stages.hdfs}
                detail={status.parquetPartition ?? undefined}
              />
            </ul>

            {status.error !== null && (
              <pre
                className="whitespace-pre-wrap rounded-sm border p-2 font-mono text-[10px]"
                style={{ borderColor: 'var(--risk-critical)', color: 'var(--ink-dim)' }}
              >
                {status.error}
              </pre>
            )}

            {done && job !== null && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 border-t pt-3 text-[11px] md:grid-cols-3"
                  style={{ borderColor: 'var(--edge)' }}>
                {[
                  ['Dataset', job.datasetName],
                  ['Rows in file', formatInt(job.report.totalRows)],
                  ['Imported to MongoDB', formatInt(job.report.mongoInserted)],
                  ['Duplicates skipped', formatInt(job.report.duplicateRows)],
                  ['Rejected rows', formatInt(job.report.failedRows)],
                  ['Spark processed', formatInt(job.report.sparkRowsProcessed ?? 0)],
                  ['Parquet partition', job.parquetPartition ?? '-'],
                  ['Processing time', job.durationMs === null ? '-' : `${(job.durationMs / 1000).toFixed(1)} s`],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="micro-label">{label}</dt>
                    <dd className="numeral truncate" title={String(value)}>{value}</dd>
                  </div>
                ))}
                <div className="col-span-2 md:col-span-3">
                  <dt className="micro-label">HDFS path</dt>
                  <dd className="numeral break-all text-[10px]" style={{ color: 'var(--accent)' }}>
                    {job.hdfsPath ?? '-'}
                  </dd>
                </div>
              </dl>
            )}

            {job !== null && job.errors.length > 0 && (
              <details>
                <summary className="cursor-pointer text-[11px]" style={{ color: 'var(--accent-warm)' }}>
                  {formatInt(job.report.failedRows)} rejected row(s) - show first {job.errors.length}
                </summary>
                <ul className="mt-1 space-y-0.5">
                  {job.errors.map((rowError, index) => (
                    <li
                      key={`${rowError.row}-${index}`}
                      className="numeral text-[10px]"
                      style={{ color: 'var(--ink-faint)' }}
                    >
                      row {rowError.row}
                      {rowError.column === undefined ? '' : ` · ${rowError.column}`}: {rowError.message}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel label="Recent Ingestions">
          {history.length === 0 ? (
            <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
              No ingestions yet.
            </p>
          ) : (
            <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                  <th className="micro-label pb-2 text-left font-normal">Dataset</th>
                  <th className="micro-label pb-2 text-right font-normal">Rows</th>
                  <th className="micro-label pb-2 text-left font-normal">Partition</th>
                  <th className="micro-label pb-2 text-left font-normal">Status</th>
                </tr>
              </thead>
              <tbody>
                {history.map((row) => (
                  <tr
                    key={row.ingestionId}
                    className="cursor-pointer border-b hover:bg-panel-alt"
                    style={{ borderColor: 'var(--edge)' }}
                    onClick={() => setActiveId(row.ingestionId)}
                  >
                    <td className="truncate py-1.5" title={row.datasetName}>{row.datasetName}</td>
                    <td className="numeral py-1.5 text-right">{formatInt(row.report.mongoInserted)}</td>
                    <td className="numeral py-1.5">{row.parquetPartition ?? '-'}</td>
                    <td className="py-1.5">
                      <span
                        className="numeral text-[10px]"
                        style={{
                          color:
                            row.status === 'COMPLETED'
                              ? 'var(--risk-low)'
                              : row.status === 'FAILED'
                                ? 'var(--risk-critical)'
                                : 'var(--accent)',
                        }}
                      >
                        {row.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel label="HDFS Parquet Partitions" note="Every upload adds a partition. None are ever deleted.">
          {partitions.length === 0 ? (
            <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
              No partitions yet.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {partitions.map((partition) => (
                <li key={partition.partition} className="flex items-center justify-between text-[11px]">
                  <span className="numeral">ingestion_date={partition.partition}</span>
                  <span className="numeral" style={{ color: 'var(--ink-faint)' }}>
                    {partition.files} file(s) · {(partition.bytes / 1024).toFixed(0)} KB
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
