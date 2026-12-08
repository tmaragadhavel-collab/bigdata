/**
 * pages/SystemInfo.tsx
 *
 * What is running, what the data is, and what this project does NOT claim.
 * The honesty statements are on this page in full, not paraphrased.
 */

import { useDatasetMetadata } from '@/hooks/queries';
import { useBackendHealth } from '@/hooks/useBackendHealth';
import { Panel, QueryState, Skeleton, Tag } from '@/components/common';
import { backendBaseUrl } from '@/services/ingestionApi';
import { ALL_FACTORS, RISK_CONFIG, RISK_LEVELS, riskLevelRange } from '@/utils/riskConfig';
import { configuredProviderKind } from '@/services/providerFactory';
import { formatInt, formatNumber, formatTimestamp } from '@/utils/formatters';

const APP_VERSION = '1.0.0';

/** Pinned versions, kept in step with package.json. */
const LIBRARIES: readonly [string, string][] = [
  ['React', '18.3.1'],
  ['TypeScript', '5.4.5'],
  ['Vite', '5.2.11'],
  ['Tailwind CSS', '3.4.3'],
  ['Recharts', '2.12.7'],
  ['TanStack Query', '5.36.1'],
  ['react-router-dom', '6.23.1'],
  ['Vitest', '1.6.0'],
  ['Express (backend)', '4.19.2'],
  ['MongoDB driver', '6.8.0'],
  ['Apache Spark', '3.5.9'],
  ['Hadoop', '3.3.6'],
];

const HONESTY: readonly string[] = [
  'This dashboard runs in DEMO MODE. The charts are computed from a static snapshot of Dataset_Year_2020.csv - they are not live sensor readings.',
  'The dataset has no timestamps and no sensor fields. It is a single 2020 reliability snapshot, so no trend over time can be drawn, and none is.',
  'Risk is the trained model\'s predicted probability for the historical "burned during 2020" label, on a 0-100 scale. The earlier formula-based Analytical Risk Score has been removed. The probability is NOT calibrated and is NOT a forecast of future failure.',
  'The dataset has no ID column. IDs TR-00001... are assigned by row order and are a presentation convenience, not real asset tags.',
  'LOCATION is binary with undocumented meaning. It is shown as "Location 0" / "Location 1" and never interpreted as urban/rural or substation.',
  '"km of network LT" has a known data-quality problem: around a third of values exceed 1,000 km. The raw value is kept, flagged, and excluded from the risk score.',
  '"Air network" is effectively constant (99.8% are 1), so it carries no discriminating information and is excluded from the risk score.',
  'Rows identical to another row are flagged, never dropped: without an ID column they may be genuinely different transformers.',
  'Every feature in this dataset correlates only weakly with the burned outcome. The Risk Analysis page reports the measured ROC AUC as-is, including when it is unflattering.',
  'The simulated sensor panel on the transformer detail page is clearly labelled SIMULATED and is not part of Dataset_Year_2020.csv.',
];

function Row({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b py-1.5" style={{ borderColor: 'var(--edge)' }}>
      <span className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
        {label}
      </span>
      <span className="numeral truncate text-[11px]" title={value}>
        {value}
      </span>
    </div>
  );
}

export default function SystemInfoPage(): JSX.Element {
  const meta = useDatasetMetadata();
  const health = useBackendHealth();
  const h = health.data;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel label="Application">
          <Row label="Version" value={APP_VERSION} />
          <Row label="Data mode" value="DEMO MODE - static snapshot" />
          <Row label="Dashboard provider" value={configuredProviderKind()} />
          <Row label="Ingestion backend" value={backendBaseUrl()} />
          <Row
            label="Backend reachable"
            value={h === undefined ? 'no' : 'yes'}
          />
        </Panel>

        <Panel label="Pipeline Dependencies" note="Probed live, not asserted.">
          {h === undefined ? (
            <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
              The ingestion backend is not reachable, so MongoDB, HDFS and Spark status cannot be
              determined. Start it with: cd backend &amp;&amp; npm run dev
            </p>
          ) : (
            <>
              <Row label="MongoDB" value={`${h.mongodb.ok ? 'OK' : 'FAILED'} - ${h.mongodb.database}`} />
              <Row label="WSL" value={`${h.wsl.ok ? 'OK' : 'FAILED'} - ${h.wsl.distro}`} />
              <Row label="HDFS" value={`${h.hdfs.ok ? 'OK' : 'FAILED'} - ${h.hdfs.namenode}`} />
              <Row label="Spark" value={`${h.spark.ok ? 'OK' : 'FAILED'} - ${h.spark.sparkHome}`} />
              {h.hdfs.safeMode === true && (
                <p className="mt-2 text-[11px]" style={{ color: 'var(--risk-critical)' }}>
                  NameNode is in SAFE MODE - writes will be rejected.
                </p>
              )}
            </>
          )}
        </Panel>
      </div>

      {/* --------------------------------------------------- dataset card */}
      <QueryState query={meta} skeleton={<Skeleton rows={6} />}>
        {(m) => (
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel label="Dataset">
              <Row label="Source file" value={m.sourceFile} />
              <Row label="Year" value={String(m.datasetYear)} />
              <Row
                label="Rows"
                value={`${formatInt(m.loadedRowCount)} loaded of ${formatInt(m.totalRowCount)}`}
              />
              <Row label="Columns" value={String(m.columnCount)} />
              <Row label="ID scheme" value={m.idScheme} />
              <Row label="Has timestamps" value="no" />
              <Row label="Has sensor fields" value="no" />
              <Row label="Snapshot generated" value={formatTimestamp(m.generatedAt)} />
              <Row label="Loaded at" value={formatTimestamp(m.loadedAt)} />
            </Panel>

            <Panel label="Data Quality Report" note="From public/data/data_quality.json.">
              <Row label="Null cells" value={formatInt(m.quality.totalNullCount)} />
              <Row label="Duplicate rows (extra copies)" value={formatInt(m.quality.duplicateRowCount)} />
              <Row label="Rows in duplicate groups" value={formatInt(m.quality.duplicateGroupRowCount)} />
              <Row label="Suspect km values (> 1000)" value={formatInt(m.quality.kmLtSuspectCount)} />
              <Row label="Sampled" value={m.quality.sampled ? `yes (seed ${m.quality.sampleSeed ?? '-'})` : 'no'} />
              <div className="mt-3 space-y-1">
                {m.quality.notes.map((note) => (
                  <p key={note} className="text-[10px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
                    · {note}
                  </p>
                ))}
              </div>
            </Panel>
          </div>
        )}
      </QueryState>

      {/* ------------------------------------------------ risk config card */}
      <Panel label="Risk Configuration" note="Read directly from utils/riskConfig.ts.">
        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <p className="micro-label mb-1.5">Thresholds</p>
            {RISK_LEVELS.map((level) => {
              const range = riskLevelRange(level);
              return <Row key={level} label={level} value={`${range.min} - ${range.max}`} />;
            })}
            <p className="mt-2 text-[11px]" style={{ color: 'var(--ink-dim)' }}>
              Combination: {RISK_CONFIG.combination} - score = 100 x sqrt(likelihood x impact)
            </p>
          </div>
          <div>
            <p className="micro-label mb-1.5">Weights</p>
            {ALL_FACTORS.map((factor) => (
              <Row
                key={factor.field}
                label={`${factor.label} (${factor.group})`}
                value={factor.weight === 0 ? 'excluded' : formatNumber(factor.weight, 2)}
              />
            ))}
          </div>
        </div>
      </Panel>

      {/* ------------------------------------------------------ libraries */}
      <Panel label="Library Versions">
        <div className="grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
          {LIBRARIES.map(([name, version]) => (
            <Row key={name} label={name} value={version} />
          ))}
        </div>
      </Panel>

      {/* -------------------------------------------------------- honesty */}
      <Panel
        label="What This Project Does and Does Not Claim"
        note="These statements are the project's honesty requirements, stated in full."
      >
        <ul className="space-y-2">
          {HONESTY.map((statement) => (
            <li key={statement} className="flex items-start gap-2 text-[11px] leading-snug">
              <span className="mt-0.5 shrink-0">
                <Tag tone="warn">note</Tag>
              </span>
              <span style={{ color: 'var(--ink-dim)' }}>{statement}</span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
