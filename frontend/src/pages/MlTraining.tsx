/**
 * pages/MlTraining.tsx
 *
 * ML Model Training & Evaluation.
 *
 * Everything shown here comes from a real API response. There are no
 * placeholder metrics and no simulated progress - the progress bar reflects
 * the training job's actual stage, reported by the backend.
 *
 * Three different numbers are deliberately kept apart and never blended:
 *   - the model risk score shown across the dashboard (this model's output)
 *   - the ML model's predicted probability (this page)
 *   - the observed historical outcome, Burned transformers 2020 (the label)
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  CircleDashed,
  Loader2,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';

import {
  STAGE_LABELS,
  fetchMlMetrics,
  fetchMlModels,
  fetchMlReadiness,
  fetchTrainingStatus,
  startTraining,
  type MetricsDocument,
  type MlReadiness,
  type ModelMetrics,
  type ModelSummary,
  type TrainingJobView,
} from '@/services/mlApi';
import { ApiError } from '@/services/ingestionApi';
import { EmptyState, Panel, Skeleton, Tag } from '@/components/common';
import { formatInt, formatNumber, formatPct, formatTimestamp } from '@/utils/formatters';

const POLL_MS = 2000;
const TERMINAL = new Set(['COMPLETED', 'FAILED']);

/* ------------------------------------------------------------- fragments */

function ReadinessStrip({ readiness }: { readiness: MlReadiness | null }): JSX.Element | null {
  if (readiness === null) return null;
  const rows = [
    { label: 'HDFS', ok: readiness.hdfs.ok, detail: readiness.hdfs.detail },
    { label: 'Spark', ok: readiness.spark.ok, detail: readiness.spark.detail },
    { label: 'scikit-learn', ok: readiness.python.ok, detail: readiness.python.detail },
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {rows.map((row) => (
        <span
          key={row.label}
          title={row.detail}
          className="flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[10px]"
          style={{
            borderColor: row.ok ? 'var(--edge-strong)' : 'var(--risk-critical)',
            color: row.ok ? 'var(--ink-dim)' : 'var(--risk-critical)',
          }}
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
            {row.ok ? 'ready' : 'unavailable'}
          </span>
        </span>
      ))}
    </div>
  );
}

function MetricTile({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
}): JSX.Element {
  return (
    <div className="rounded-sm border p-2.5" style={{ borderColor: 'var(--edge)' }}>
      <p className="micro-label">{label}</p>
      <p
        className="numeral text-xl font-semibold leading-tight"
        style={{ color: accent ?? 'var(--accent)' }}
      >
        {value}
      </p>
      {sub !== undefined && (
        <p className="text-[10px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
          {sub}
        </p>
      )}
    </div>
  );
}

/** 2x2 grid of actual vs predicted, labelled in plain words. */
function ConfusionMatrixPanel({ metrics }: { metrics: ModelMetrics }): JSX.Element {
  const cm = metrics.confusion_matrix;
  const cell = (
    value: number,
    label: string,
    good: boolean,
  ): JSX.Element => (
    <div
      className="rounded-sm border p-2 text-center"
      style={{
        borderColor: 'var(--edge)',
        backgroundColor: good ? 'transparent' : 'var(--panel-alt)',
      }}
    >
      <p className="numeral text-lg font-semibold">{formatInt(value)}</p>
      <p className="text-[10px] leading-tight" style={{ color: 'var(--ink-faint)' }}>
        {label}
      </p>
    </div>
  );

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[auto_1fr_1fr] items-center gap-1.5 text-[10px]">
        <span />
        <span className="micro-label text-center">predicted not burned</span>
        <span className="micro-label text-center">predicted burned</span>

        <span className="micro-label pr-1 text-right">actual
          <br />not burned</span>
        {cell(cm.true_negative, 'correct', true)}
        {cell(cm.false_positive, 'false alarm', false)}

        <span className="micro-label pr-1 text-right">actual
          <br />burned</span>
        {cell(cm.false_negative, 'MISSED failure', false)}
        {cell(cm.true_positive, 'caught', true)}
      </div>
      <p className="text-[10px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
        At threshold {metrics.threshold}. The bottom-left cell is the one that matters
        operationally: {formatInt(cm.false_negative)} real failures the model did not flag.
      </p>
    </div>
  );
}

function ModelMetricsPanel({
  name,
  role,
  metrics,
  importance,
}: {
  name: string;
  role: string;
  metrics: ModelMetrics;
  importance: { feature: string; value: number; kind: string }[] | null;
}): JSX.Element {
  const roc = metrics.roc_auc;
  const tone =
    roc === null ? 'var(--ink-faint)'
      : roc >= 0.7 ? 'var(--risk-low)'
        : roc >= 0.6 ? 'var(--risk-medium)'
          : 'var(--risk-high)';

  const lift =
    metrics.pr_auc !== null && metrics.pr_auc_baseline > 0
      ? metrics.pr_auc / metrics.pr_auc_baseline
      : null;

  return (
    <Panel label={`${name.replace(/_/g, ' ')} — ${role}`}>
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <MetricTile
            label="ROC AUC (test)"
            value={roc === null ? '-' : roc.toFixed(4)}
            sub="0.5 = chance"
            accent={tone}
          />
          <MetricTile
            label="PR AUC (test)"
            value={metrics.pr_auc === null ? '-' : metrics.pr_auc.toFixed(4)}
            sub={`baseline ${metrics.pr_auc_baseline.toFixed(4)}${lift === null ? '' : ` · ${lift.toFixed(2)}x lift`}`}
            accent={tone}
          />
          <MetricTile
            label="Recall (burned)"
            value={formatPct(metrics.per_class.burned.recall * 100, 1)}
            sub={`of ${formatInt(metrics.per_class.burned.support)} real failures`}
          />
          <MetricTile
            label="Precision (burned)"
            value={formatPct(metrics.per_class.burned.precision * 100, 1)}
            sub="of the units it flags"
          />
        </div>

        {metrics.interpretation !== undefined && (
          <p
            className="rounded-sm border p-2 text-[11px] leading-snug"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink-dim)' }}
          >
            {metrics.interpretation}
          </p>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <p className="micro-label mb-1.5">Actual vs predicted</p>
            <ConfusionMatrixPanel metrics={metrics} />
          </div>

          <div>
            <p className="micro-label mb-1.5">Per-class results</p>
            <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                  <th className="micro-label pb-1.5 text-left font-normal">Class</th>
                  <th className="micro-label px-2 pb-1.5 text-right font-normal">Support</th>
                  <th className="micro-label px-2 pb-1.5 text-right font-normal">Precision</th>
                  <th className="micro-label px-2 pb-1.5 text-right font-normal">Recall</th>
                  <th className="micro-label pb-1.5 text-right font-normal">F1</th>
                </tr>
              </thead>
              <tbody>
                {([['burned', metrics.per_class.burned], ['not burned', metrics.per_class.not_burned]] as const).map(
                  ([label, cls]) => (
                    <tr key={label} className="border-b" style={{ borderColor: 'var(--edge)' }}>
                      <td className="py-1.5">{label}</td>
                      <td className="numeral px-2 py-1.5 text-right">{formatInt(cls.support)}</td>
                      <td className="numeral px-2 py-1.5 text-right">{cls.precision.toFixed(3)}</td>
                      <td className="numeral px-2 py-1.5 text-right">{cls.recall.toFixed(3)}</td>
                      <td className="numeral py-1.5 text-right">{cls.f1.toFixed(3)}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>

            <p className="micro-label mb-1 mt-3">Baseline to beat</p>
            <p className="text-[11px] leading-snug" style={{ color: 'var(--ink-dim)' }}>
              Always predicting &quot;not burned&quot; scores{' '}
              <span className="numeral">
                {formatPct(metrics.baselines.always_predict_not_burned.accuracy * 100, 1)}
              </span>{' '}
              accuracy and catches{' '}
              <span className="numeral" style={{ color: 'var(--risk-critical)' }}>
                zero
              </span>{' '}
              failures. That is why accuracy is not reported as a headline here.
            </p>
          </div>
        </div>

        {importance !== null && importance.length > 0 && (
          <div>
            <p className="micro-label mb-1.5">
              Feature importance ({importance[0]?.kind.replace(/_/g, ' ')})
            </p>
            <ul className="space-y-1">
              {importance.slice(0, 10).map((item) => {
                const max = importance[0]?.value ?? 1;
                return (
                  <li key={item.feature}>
                    <div className="flex items-baseline justify-between gap-2 text-[10px]">
                      <span className="truncate" style={{ color: 'var(--ink-dim)' }}>
                        {item.feature.replace(/^(numeric|categorical)__/, '')}
                      </span>
                      <span className="numeral shrink-0" style={{ color: 'var(--ink-faint)' }}>
                        {item.value.toFixed(4)}
                      </span>
                    </div>
                    <div
                      className="mt-0.5 h-1.5 w-full overflow-hidden rounded-sm"
                      style={{ backgroundColor: 'var(--panel-alt)' }}
                    >
                      <div
                        className="h-full rounded-sm"
                        style={{
                          width: `${max > 0 ? (item.value / max) * 100 : 0}%`,
                          backgroundColor: 'var(--accent)',
                        }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ page */

export default function MlTrainingPage(): JSX.Element {
  const [readiness, setReadiness] = useState<MlReadiness | null>(null);
  const [job, setJob] = useState<TrainingJobView | null>(null);
  const [metrics, setMetrics] = useState<MetricsDocument | null>(null);
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [error, setError] = useState<{ message: string; hints: readonly string[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);

  const pollRef = useRef<number | null>(null);

  const loadAll = useCallback(async (): Promise<void> => {
    const [r, j, m] = await Promise.allSettled([
      fetchMlReadiness(),
      fetchTrainingStatus(),
      fetchMlModels(),
    ]);
    if (r.status === 'fulfilled') setReadiness(r.value);
    if (j.status === 'fulfilled') setJob(j.value);
    if (m.status === 'fulfilled') setModels(m.value.models);

    try {
      setMetrics(await fetchMlMetrics());
    } catch {
      setMetrics(null); // No model trained yet is a normal state, not an error.
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  /** Poll only while a job is actually running. */
  useEffect(() => {
    if (job === null || job.running !== true) return undefined;

    const tick = async (): Promise<void> => {
      try {
        const next = await fetchTrainingStatus(job.jobId);
        setJob(next);
        if (TERMINAL.has(next.stage)) {
          if (pollRef.current !== null) window.clearInterval(pollRef.current);
          pollRef.current = null;
          await loadAll();
        }
      } catch {
        // A transient poll failure is not fatal; the next tick retries.
      }
    };

    pollRef.current = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
      pollRef.current = null;
    };
  }, [job, loadAll]);

  const onTrain = async (): Promise<void> => {
    setStarting(true);
    setError(null);
    try {
      setJob(await startTraining());
    } catch (caught) {
      setError({
        message: caught instanceof Error ? caught.message : String(caught),
        hints: caught instanceof ApiError ? caught.details : [],
      });
    } finally {
      setStarting(false);
    }
  };

  const running = job?.running === true;
  const blocked =
    readiness !== null &&
    (!readiness.hdfs.ok || !readiness.spark.ok || !readiness.python.ok);

  if (loading) {
    return (
      <Panel label="ML Model Training &amp; Evaluation">
        <Skeleton rows={8} />
      </Panel>
    );
  }

  return (
    <div className="space-y-4">
      {/* --------------------------------------------------- control panel */}
      <Panel
        label="ML Model Training &amp; Evaluation"
        note="Trains on the real Parquet dataset in HDFS. Historical binary classification of the 2020 outcome - not a forecast of future failures."
        actions={
          <button
            type="button"
            onClick={() => void loadAll()}
            className="flex items-center gap-1 rounded-sm border px-2 py-1 text-[10px]"
            style={{ borderColor: 'var(--edge-strong)' }}
          >
            <RefreshCw size={11} aria-hidden />
            Refresh
          </button>
        }
      >
        <div className="space-y-3">
          <ReadinessStrip readiness={readiness} />

          {readiness !== null && (
            <dl className="grid gap-3 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
              <div className="lg:col-span-2">
                <dt className="micro-label">HDFS training source</dt>
                <dd className="numeral break-all" style={{ color: 'var(--accent)' }}>
                  {readiness.hdfs.source}
                </dd>
              </div>
              <div>
                <dt className="micro-label">Model artifacts</dt>
                <dd className="numeral break-all text-[10px]">{readiness.modelsDir}</dd>
              </div>
              <div>
                <dt className="micro-label">Trained model available</dt>
                <dd className="numeral">{readiness.hasModel ? 'yes' : 'no'}</dd>
              </div>
            </dl>
          )}

          {blocked && (
            <p
              className="flex items-start gap-1.5 text-[11px]"
              style={{ color: 'var(--risk-critical)' }}
            >
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
              <span>
                Training cannot start: a dependency is unavailable. Training reads exclusively
                from HDFS, so nothing can run until it is reachable.
              </span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void onTrain()}
              disabled={running || starting || blocked}
              className="flex items-center gap-1.5 rounded-sm px-3 py-2 text-[11px] font-medium disabled:opacity-40"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
            >
              {running || starting ? (
                <Loader2 size={13} className="animate-spin" aria-hidden />
              ) : (
                <Play size={13} aria-hidden />
              )}
              {running ? 'Training in progress' : 'Start Training'}
            </button>
            <span className="text-[10px]" style={{ color: 'var(--ink-faint)' }}>
              Runs asynchronously. One job at a time; the rest of the API stays responsive.
            </span>
          </div>

          {error !== null && (
            <div
              role="alert"
              className="rounded-sm border p-2.5"
              style={{ borderColor: 'var(--risk-critical)' }}
            >
              <p className="flex items-center gap-1.5 text-[11px] font-semibold">
                <XCircle size={12} style={{ color: 'var(--risk-critical)' }} aria-hidden />
                {error.message}
              </p>
              {error.hints.map((hint) => (
                <p key={hint} className="mt-1 text-[10px]" style={{ color: 'var(--ink-dim)' }}>
                  {hint}
                </p>
              ))}
            </div>
          )}
        </div>
      </Panel>

      {/* ------------------------------------------------------- job status */}
      {job !== null && job.stage !== 'NONE' && (
        <Panel
          label={`Training Job ${job.jobId ?? ''}`}
          note="Progress reflects the job's actual stage, reported by the backend."
        >
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-baseline justify-between text-[11px]">
                <span>{STAGE_LABELS[job.stage]}</span>
                <span className="numeral" style={{ color: 'var(--ink-faint)' }}>
                  {job.progress ?? 0}%
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-sm"
                style={{ backgroundColor: 'var(--panel-alt)' }}
                role="progressbar"
                aria-valuenow={job.progress ?? 0}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full rounded-sm transition-all duration-500"
                  style={{
                    width: `${job.progress ?? 0}%`,
                    backgroundColor:
                      job.stage === 'FAILED' ? 'var(--risk-critical)' : 'var(--accent)',
                  }}
                />
              </div>
            </div>

            {job.stage === 'COMPLETED' && (
              <p className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--risk-low)' }}>
                <CheckCircle2 size={13} aria-hidden />
                Model {job.version} ({job.selectedModel}) trained on{' '}
                {formatInt(job.rowsUsed ?? 0)} rows in{' '}
                {((job.durationMs ?? 0) / 1000).toFixed(1)}s.
              </p>
            )}

            {job.error !== null && job.error !== undefined && (
              <pre
                className="whitespace-pre-wrap rounded-sm border p-2 font-mono text-[10px]"
                style={{ borderColor: 'var(--risk-critical)', color: 'var(--ink-dim)' }}
              >
                {job.error}
              </pre>
            )}

            {job.logLines !== undefined && job.logLines.length > 0 && (
              <details>
                <summary className="cursor-pointer text-[11px]" style={{ color: 'var(--accent)' }}>
                  Training log ({job.logLines.length} lines)
                </summary>
                <pre
                  className="mt-1 max-h-[260px] overflow-y-auto whitespace-pre-wrap rounded-sm border p-2 font-mono text-[10px]"
                  style={{ borderColor: 'var(--edge)', color: 'var(--ink-dim)' }}
                >
                  {job.logLines.join('\n')}
                </pre>
              </details>
            )}
          </div>
        </Panel>
      )}

      {/* ----------------------------------------------------- dataset card */}
      {metrics?.metadata != null && (
        <Panel label="Training Data" note="As actually read from HDFS for the selected model.">
          <div className="grid gap-3 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <p className="micro-label">Rows in source</p>
              <p className="numeral">{formatInt(metrics.metadata.rows_in_source)}</p>
            </div>
            <div>
              <p className="micro-label">Rows used</p>
              <p className="numeral">{formatInt(metrics.metadata.rows_used)}</p>
            </div>
            <div>
              <p className="micro-label">Label: burned</p>
              <p className="numeral" style={{ color: 'var(--risk-critical)' }}>
                {formatInt(metrics.metadata.label_distribution.burned)} (
                {formatPct(metrics.metadata.label_distribution.positive_rate * 100, 2)})
              </p>
            </div>
            <div>
              <p className="micro-label">Label: not burned</p>
              <p className="numeral">{formatInt(metrics.metadata.label_distribution.not_burned)}</p>
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <p className="micro-label">Features used ({metrics.metadata.feature_columns.length})</p>
              <p className="numeral text-[10px]" style={{ color: 'var(--ink-dim)' }}>
                {metrics.metadata.feature_columns.join(', ')}
              </p>
            </div>
            {Object.keys(metrics.metadata.excluded_rows).length > 0 && (
              <div className="sm:col-span-2 lg:col-span-4">
                <p className="micro-label">Rows excluded</p>
                <p className="numeral text-[10px]" style={{ color: 'var(--accent-warm)' }}>
                  {Object.entries(metrics.metadata.excluded_rows)
                    .map(([reason, count]) => `${formatInt(count)} (${reason.replace(/_/g, ' ')})`)
                    .join(' · ')}
                </p>
              </div>
            )}
          </div>

          {metrics.featureSchema !== null && (
            <details className="mt-3">
              <summary className="cursor-pointer text-[11px]" style={{ color: 'var(--accent)' }}>
                Excluded columns and why ({metrics.featureSchema.excluded.length})
              </summary>
              <ul className="mt-1 space-y-1">
                {metrics.featureSchema.excluded.map((column) => (
                  <li key={column.name} className="text-[10px] leading-snug">
                    <span className="numeral" style={{ color: 'var(--accent-warm)' }}>
                      {column.name}
                    </span>
                    <span style={{ color: 'var(--ink-faint)' }}> — {column.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Panel>
      )}

      {/* ---------------------------------------------------------- metrics */}
      {metrics?.metrics != null ? (
        <>
          <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
            Selected: <span className="numeral">{metrics.metrics.selected_model}</span> on{' '}
            {metrics.metrics.selection_metric} = {metrics.metrics.selection_score.toFixed(4)}. The
            winner is chosen by cross-validation on the training split, never by test performance.
          </p>
          {Object.entries(metrics.metrics.models).map(([name, info]) => (
            <ModelMetricsPanel
              key={name}
              name={name}
              role={info.role}
              metrics={info.metrics}
              importance={info.feature_importance}
            />
          ))}
        </>
      ) : (
        <Panel label="Evaluation Results">
          <EmptyState message="No model has been trained yet. Press Start Training to build one from the HDFS dataset." />
        </Panel>
      )}

      {/* --------------------------------------------------- version history */}
      <Panel label="Model Version History" note="Artifacts on disk, newest first.">
        {models.length === 0 ? (
          <EmptyState message="No model versions yet." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                  <th className="micro-label pb-2 text-left font-normal">Version</th>
                  <th className="micro-label px-2 pb-2 text-left font-normal">Model</th>
                  <th className="micro-label px-2 pb-2 text-right font-normal">Rows</th>
                  <th className="micro-label px-2 pb-2 text-right font-normal">Burned</th>
                  <th className="micro-label px-2 pb-2 text-right font-normal">ROC AUC</th>
                  <th className="micro-label px-2 pb-2 text-right font-normal">PR AUC</th>
                  <th className="micro-label px-2 pb-2 text-left font-normal">Trained</th>
                  <th className="micro-label pb-2 text-left font-normal">State</th>
                </tr>
              </thead>
              <tbody>
                {models.map((model) => (
                  <tr key={model.version} className="border-b" style={{ borderColor: 'var(--edge)' }}>
                    <td className="numeral py-1.5">{model.version}</td>
                    <td className="px-2 py-1.5">{model.modelType ?? '-'}</td>
                    <td className="numeral px-2 py-1.5 text-right">
                      {model.rowsUsed === null ? '-' : formatInt(model.rowsUsed)}
                    </td>
                    <td className="numeral px-2 py-1.5 text-right">
                      {model.positives === null ? '-' : formatInt(model.positives)}
                    </td>
                    <td className="numeral px-2 py-1.5 text-right">
                      {model.rocAuc === null ? '-' : formatNumber(model.rocAuc, 4)}
                    </td>
                    <td className="numeral px-2 py-1.5 text-right">
                      {model.prAuc === null ? '-' : formatNumber(model.prAuc, 4)}
                    </td>
                    <td className="numeral px-2 py-1.5 text-[10px]">
                      {model.createdAt === null ? '-' : formatTimestamp(model.createdAt)}
                    </td>
                    <td className="py-1.5">
                      {model.selected ? <Tag tone="accent">selected</Tag> : <Tag>archived</Tag>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* ------------------------------------------------------ limitations */}
      {metrics?.metadata != null && (
        <Panel label="What This Model Does and Does Not Do">
          <ul className="space-y-1.5">
            {metrics.metadata.limitations.map((limitation) => (
              <li key={limitation} className="flex items-start gap-2 text-[11px] leading-snug">
                <CircleDashed size={11} className="mt-0.5 shrink-0" style={{ color: 'var(--accent-warm)' }} aria-hidden />
                <span style={{ color: 'var(--ink-dim)' }}>{limitation}</span>
              </li>
            ))}
            <li className="flex items-start gap-2 text-[11px] leading-snug">
              <Brain size={11} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
              <span style={{ color: 'var(--ink-dim)' }}>
                Three distinct numbers exist in this app and must not be conflated: the
                formula-based <strong>Analytical Risk Score</strong> shown elsewhere, the{' '}
                <strong>ML probability</strong> on this page, and the observed historical{' '}
                <strong>Burned 2020</strong> outcome used as the training label.
              </span>
            </li>
          </ul>
        </Panel>
      )}
    </div>
  );
}
