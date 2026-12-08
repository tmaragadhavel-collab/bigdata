/**
 * components/Layout/PipelineStrip.tsx
 *
 * The architecture bar under the top bar - the equivalent of the reference
 * dashboard's "PIPELINE ARCHITECTURE" strip.
 *
 * Every stage's status is RESOLVED FROM THE BACKEND HEALTH CHECK, never
 * hardcoded. A stage is "active" only when the backend reports its dependency
 * reachable, "down" when the backend says it is broken, and "planned" when the
 * backend itself cannot be reached. No throughput figures are invented.
 */

import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';

import { useBackendHealth, stageStates, type StageState } from '@/hooks/useBackendHealth';
import { formatInt } from '@/utils/formatters';

interface Stage {
  readonly name: string;
  readonly key: string;
  readonly detail: string;
}

const STAGES: readonly Stage[] = [
  { name: 'CSV', key: 'csv', detail: 'Uploaded through the Dataset Upload page' },
  { name: 'MongoDB', key: 'mongodb', detail: 'Validated rows, with ingestion metadata' },
  { name: 'PySpark', key: 'spark', detail: 'Cleaning, casting, risk scoring, aggregation' },
  { name: 'Parquet', key: 'parquet', detail: 'Columnar output, partitioned by ingestion_date' },
  { name: 'HDFS', key: 'hdfs', detail: '/bigdata/transformer/parquet' },
  { name: 'Dashboard', key: 'dashboard', detail: 'Analytics API -> this app' },
];

const COLORS: Record<StageState, { text: string; led: string }> = {
  active: { text: 'var(--accent)', led: 'var(--risk-low)' },
  down: { text: 'var(--risk-critical)', led: 'var(--risk-critical)' },
  planned: { text: 'var(--ink-faint)', led: 'var(--ink-faint)' },
};

export function PipelineStrip({ loadedCount }: { loadedCount: number | undefined }): JSX.Element {
  const health = useBackendHealth();
  const states = stageStates(health.data);
  const backendUp = health.data !== undefined;
  const allLive =
    backendUp &&
    health.data.mongodb.ok &&
    health.data.spark.ok &&
    health.data.hdfs.ok;

  return (
    <div
      className="flex flex-wrap items-center gap-x-1.5 gap-y-2 border-b px-5 py-2"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--panel-alt)' }}
    >
      <span className="micro-label mr-2">Pipeline</span>

      {STAGES.map((stage, index) => {
        const state = states[stage.key] ?? 'planned';
        const color = COLORS[state];
        return (
          <span key={stage.key} className="flex items-center gap-1">
            {index > 0 && (
              <ChevronRight size={11} style={{ color: 'var(--ink-faint)' }} aria-hidden />
            )}
            <span
              title={`${stage.detail} - ${state}`}
              className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                color: color.text,
                border: `1px solid ${state === 'active' ? 'var(--edge-strong)' : 'transparent'}`,
              }}
            >
              <span
                className="led"
                style={{ backgroundColor: color.led, color: color.led }}
                aria-hidden
              />
              {stage.name}
            </span>
          </span>
        );
      })}

      <span className="ml-auto flex items-center gap-3">
        {loadedCount !== undefined && (
          <span className="numeral text-[10px]" style={{ color: 'var(--ink-dim)' }}>
            {formatInt(loadedCount)} records served from HDFS
          </span>
        )}
        <span
          className="numeral rounded-sm border px-1.5 py-0.5 text-[10px] uppercase tracking-wider"
          style={{
            borderColor: allLive ? 'var(--risk-low)' : 'var(--ink-faint)',
            color: allLive ? 'var(--risk-low)' : 'var(--ink-faint)',
          }}
          title={
            allLive
              ? 'MongoDB, PySpark and HDFS all reachable - uploads run the real pipeline'
              : 'A pipeline dependency is unavailable; the dashboard cannot serve data'
          }
        >
          {allLive ? 'Hadoop pipeline live' : 'Pipeline unavailable'}
        </span>
        <Link
          to="/upload"
          className="text-[10px] underline-offset-2 hover:underline"
          style={{ color: 'var(--accent)' }}
        >
          Upload
        </Link>
      </span>
    </div>
  );
}
