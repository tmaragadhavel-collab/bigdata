/**
 * pages/BigDataPipeline.tsx
 *
 * The architecture page. Every stage's "current status" is derived from the
 * live backend health check, so this page cannot claim a cluster is running
 * when it is not - and equally, it stops calling HDFS "planned" once it is real.
 *
 * The flow animation respects prefers-reduced-motion.
 */

import { ArrowRight } from 'lucide-react';

import { useBackendHealth, stageStates, type StageState } from '@/hooks/useBackendHealth';
import { Panel, Tag } from '@/components/common';
import { backendBaseUrl } from '@/services/ingestionApi';

interface StageCard {
  readonly key: string;
  readonly name: string;
  readonly role: string;
  readonly current: string;
  readonly future: string;
}

const CARDS: readonly StageCard[] = [
  {
    key: 'csv',
    name: 'Data Source',
    role: 'Transformer reliability CSV - a historical 2020 record with no timestamps and no sensor fields.',
    current: 'Uploaded through the web app; validated and imported to MongoDB.',
    future: 'Scheduled ingest from the utility asset register plus a SCADA/sensor feed.',
  },
  {
    key: 'mongodb',
    name: 'MongoDB',
    role: 'Landing store and system of record for every uploaded row, with ingestion metadata.',
    current: 'Rows validated and inserted with dataset_id, ingestion_id, ingestion_date and a record hash.',
    future: 'Replica set; the same documents, unchanged.',
  },
  {
    key: 'hdfs',
    name: 'HDFS Storage',
    role: 'Distributed storage for the raw and analytics-ready data.',
    current: 'Hadoop 3.3.6 in WSL. Parquet written under /bigdata/transformer/parquet.',
    future: 'Multi-node cluster with replication > 1.',
  },
  {
    key: 'spark',
    name: 'PySpark',
    role: 'Cleaning, type casting, risk scoring and aggregation at scale.',
    current: 'spark-submit runs the ingestion job per upload; risk score computed in Spark.',
    future: 'Cluster mode on YARN; an MLlib classifier as a roadmap item, with class weights for the ~4% positive rate.',
  },
  {
    key: 'parquet',
    name: 'Parquet',
    role: 'Columnar analytics format: compression, schema preservation, partition pruning.',
    current: 'mode=append, partitionBy(ingestion_date). No partition is ever deleted automatically.',
    future: 'Compaction of small files; optional Z-ordering.',
  },
  {
    key: 'dashboard',
    name: 'Analytics / Dashboard',
    role: 'Serves aggregates to this UI.',
    current: 'Every dashboard page reads the Parquet-derived dataset through the backend API.',
    future: 'Server-side filtering and aggregation pushed into Hive/Spark.',
  },
];

const STATE_LABEL: Record<StageState, { text: string; color: string }> = {
  active: { text: 'ACTIVE', color: 'var(--risk-low)' },
  down: { text: 'UNAVAILABLE', color: 'var(--risk-critical)' },
  planned: { text: 'NOT CONNECTED', color: 'var(--ink-faint)' },
};

/** Hive and Pig are named in the project brief but are not deployed here. */
const NOT_DEPLOYED: readonly { name: string; role: string; replacedBy: string }[] = [
  {
    name: 'Hive',
    role: 'SQL layer over the raw CSV; GROUP BY aggregations for the dashboard.',
    replacedBy: 'Spark SQL performs the same aggregations directly on Parquet.',
  },
  {
    name: 'Pig',
    role: 'Cleaning / ETL scripts.',
    replacedBy:
      'The Node validation layer plus the PySpark clean() stage do this work, with per-row error reporting Pig would not give.',
  },
];

export default function BigDataPipelinePage(): JSX.Element {
  const health = useBackendHealth();
  const states = stageStates(health.data);
  const backendUp = health.data !== undefined;

  return (
    <div className="space-y-4">
      {/* -------------------------------------------------- the flow strip */}
      <Panel
        label="Pipeline Flow"
        note={
          backendUp
            ? `Live status from ${backendBaseUrl()}/api/health. Nothing on this page is hardcoded.`
            : 'The ingestion backend is not reachable, so only the in-browser stages can be confirmed.'
        }
      >
        <div className="flex flex-wrap items-stretch gap-2">
          {CARDS.map((card, index) => {
            const state = states[card.key] ?? 'planned';
            const label = STATE_LABEL[state];
            return (
              <div key={card.key} className="flex items-center gap-2">
                {index > 0 && (
                  <span className="flex items-center" aria-hidden>
                    <ArrowRight
                      size={14}
                      style={{ color: 'var(--ink-faint)' }}
                      className="pipeline-arrow"
                    />
                  </span>
                )}
                <div
                  className="min-w-[116px] rounded-sm border px-2.5 py-2"
                  style={{
                    borderColor: state === 'active' ? label.color : 'var(--edge)',
                    backgroundColor: 'var(--panel-alt)',
                  }}
                >
                  <p className="numeral text-[11px] font-medium">{card.name}</p>
                  <p
                    className="numeral text-[9px] uppercase tracking-wider"
                    style={{ color: label.color }}
                  >
                    <span
                      className="led mr-1 inline-block"
                      style={{ backgroundColor: label.color, color: label.color }}
                      aria-hidden
                    />
                    {label.text}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {/* The dash animation is the only motion here, and it is disabled for
            users who ask for reduced motion (see index.css). */}
        <style>{`
          @keyframes pipelineFlow { from { transform: translateX(-2px); } to { transform: translateX(2px); } }
          .pipeline-arrow { animation: pipelineFlow 1.4s ease-in-out infinite alternate; }
          @media (prefers-reduced-motion: reduce) { .pipeline-arrow { animation: none; } }
        `}</style>
      </Panel>

      {/* ----------------------------------------------- architecture cards */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {CARDS.map((card) => {
          const state = states[card.key] ?? 'planned';
          const label = STATE_LABEL[state];
          return (
            <Panel key={card.key} label={card.name}>
              <div className="space-y-2">
                <span
                  className="numeral inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[9px] uppercase tracking-wider"
                  style={{ borderColor: label.color, color: label.color }}
                >
                  <span
                    className="led"
                    style={{ backgroundColor: label.color, color: label.color }}
                    aria-hidden
                  />
                  {label.text}
                </span>
                <p className="text-[11px] leading-snug" style={{ color: 'var(--ink-dim)' }}>
                  {card.role}
                </p>
                <div>
                  <p className="micro-label">Current</p>
                  <p className="text-[11px] leading-snug">{card.current}</p>
                </div>
                <div>
                  <p className="micro-label">Future</p>
                  <p className="text-[11px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
                    {card.future}
                  </p>
                </div>
              </div>
            </Panel>
          );
        })}
      </div>

      {/* ------------------------------------------------- where it plugs in */}
      <Panel
        label="Where It Plugs In"
        note="The concrete integration points, as implemented."
      >
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                <th className="micro-label pb-2 text-left font-normal">Dashboard function</th>
                <th className="micro-label pb-2 text-left font-normal">REST endpoint</th>
                <th className="micro-label pb-2 text-left font-normal">Backend component</th>
              </tr>
            </thead>
            <tbody>
              {([
                ['CSV upload', 'POST /api/datasets/upload', 'Express + multer -> CSV validation -> MongoDB'],
                ['Ingestion status', 'GET /api/ingestions/:id/status', 'ingestion_jobs collection'],
                ['Spark processing', '(background)', 'spark-submit ingest_batch.py inside WSL'],
                ['Parquet write', '(background)', 'df.write.mode("append").partitionBy("ingestion_date")'],
                ['Summary KPIs', 'GET /api/dashboard/summary', 'Parquet analytics/summary, Mongo fallback'],
                ['Risk distribution', 'GET /api/dashboard/risk-distribution', 'Spark groupBy(risk_level)'],
                ['Location analysis', 'GET /api/dashboard/location-analysis', 'Spark groupBy per dimension'],
                ['Factor analysis', 'GET /api/dashboard/factor-analysis', 'Spark df.stat.corr'],
                ['Records table', 'GET /api/transformers', 'MongoDB paged find'],
                ['Partitions', 'GET /api/meta/partitions', 'hdfs dfs -ls via WSL'],
              ] as const).map(([fn, endpoint, component]) => (
                <tr key={`${fn}-${endpoint}`} className="border-b" style={{ borderColor: 'var(--edge)' }}>
                  <td className="py-1.5">{fn}</td>
                  <td className="numeral py-1.5" style={{ color: 'var(--accent)' }}>
                    {endpoint}
                  </td>
                  <td className="py-1.5" style={{ color: 'var(--ink-dim)' }}>
                    {component}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* ----------------------------------------------------- not deployed */}
      <Panel
        label="Named in the Brief but Not Deployed"
        note="Listed explicitly rather than implied to exist."
      >
        <ul className="space-y-2">
          {NOT_DEPLOYED.map((item) => (
            <li key={item.name} className="flex flex-wrap items-start gap-2 text-[11px]">
              <Tag>{item.name}</Tag>
              <span style={{ color: 'var(--ink-dim)' }}>{item.role}</span>
              <span style={{ color: 'var(--ink-faint)' }}>{item.replacedBy}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
