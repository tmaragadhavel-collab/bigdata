/**
 * pages/TransformerDetail.tsx
 *
 * Everything known about one transformer: all 16 source fields, the score
 * broken into its weighted contributions, a generated explanation grounded in
 * percentile ranks, and navigation through the risk ranking.
 *
 * The simulated sensor panel is clearly fenced off - see components/Simulated.
 */

import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight } from 'lucide-react';

import { useTransformerDetail } from '@/hooks/queries';
import {
  AnalyticalIndexNote,
  DataQualityNote,
  Panel,
  QueryState,
  RiskBadge,
  Skeleton,
  Tag,
} from '@/components/common';
import { SimulatedSensorPanel } from '@/components/Simulated/SimulatedSensorPanel';
import { ModelExplanation } from '@/components/Risk/ModelExplanation';
import { COLUMN_META, installationLabel, locationLabel } from '@/data/columnMeta';
import { numericField } from '@/utils/fields';
import type { Transformer } from '@/types/transformer';
import type { ThemeMode } from '@/utils/chartTheme';
import {
  burnedLabel,
  formatInt,
  formatNumber,
  formatOrdinal,
} from '@/utils/formatters';

function fieldValue(t: Transformer, field: string): string {
  if (field === 'clientType') return t.clientType;
  if (field === 'installationType') return `${installationLabel(t.installationType)}`;
  if (field === 'location') return locationLabel(t.location);
  if (field === 'burned') return burnedLabel(t.burned);
  const value = numericField(t, field);
  return Number.isInteger(value) ? formatInt(value) : formatNumber(value, 4);
}

export default function TransformerDetailPage({ mode }: { mode: ThemeMode }): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const detail = useTransformerDetail(id);

  return (
    <QueryState
      query={detail}
      skeleton={<Skeleton rows={10} />}
      isEmpty={(d) => d === null}
      emptyMessage={`No transformer with ID ${id ?? ''}.`}
    >
      {(data) => {
        if (data === null) return <></>;
        const t = data.transformer;

        return (
          <div className="space-y-4">
            {/* ------------------------------------------------- header */}
            <Panel
              label="Transformer Detail"
              actions={
                <div className="flex items-center gap-2">
                  {data.previousId !== null && (
                    <Link
                      to={`/transformers/${data.previousId}`}
                      className="flex items-center gap-1 rounded-sm border px-2 py-1 text-[10px]"
                      style={{ borderColor: 'var(--edge-strong)' }}
                    >
                      <ArrowLeft size={11} aria-hidden />
                      {data.previousId}
                    </Link>
                  )}
                  {data.nextId !== null && (
                    <Link
                      to={`/transformers/${data.nextId}`}
                      className="flex items-center gap-1 rounded-sm border px-2 py-1 text-[10px]"
                      style={{ borderColor: 'var(--edge-strong)' }}
                    >
                      {data.nextId}
                      <ArrowRight size={11} aria-hidden />
                    </Link>
                  )}
                </div>
              }
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="numeral text-xl font-semibold">{t.id}</span>
                <RiskBadge level={t.risk.level} score={t.risk.score} size="lg" />
                <span
                  className="numeral rounded-sm border px-2 py-1 text-[10px]"
                  style={{
                    borderColor: t.burned === 1 ? 'var(--risk-critical)' : 'var(--edge-strong)',
                    color: t.burned === 1 ? 'var(--risk-critical)' : 'var(--ink-faint)',
                  }}
                >
                  {burnedLabel(t.burned)}
                </span>
                <span className="numeral text-[11px]" style={{ color: 'var(--ink-faint)' }}>
                  Rank {formatInt(data.rank)} of {formatInt(data.fleetSize)} by risk score
                </span>
                {t.isDuplicate && <Tag tone="warn">duplicate row</Tag>}
                {t.kmLtSuspect && <Tag tone="warn">suspect km value</Tag>}
              </div>
              <div className="mt-3">
                <AnalyticalIndexNote />
              </div>
            </Panel>

            {/* ------------------------------------ breakdown + reasoning */}
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel
                label="Why the Model Scored It This Way"
                note="Measured on the trained model by swapping each value for the fleet-typical one."
              >
                <ModelExplanation transformer={t} mode={mode} />
              </Panel>

              <Panel
                label="Why Is This Transformer Risky?"
                note="Generated from the computed contributions and this unit's percentile rank in the fleet."
              >
                <ul className="space-y-2">
                  {data.riskReasons.map((reason) => (
                    <li
                      key={reason}
                      className="text-[11px] leading-snug"
                      style={{ color: 'var(--ink-dim)' }}
                    >
                      · {reason}
                    </li>
                  ))}
                </ul>
              </Panel>
            </div>

            {/* -------------------------------------- fleet comparisons */}
            <Panel
              label="Compared With the Fleet"
              note="Percentile rank is the share of the loaded fleet at or below this value."
            >
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead>
                    <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                      <th className="micro-label pb-2 text-left font-normal">Field</th>
                      <th className="micro-label pb-2 text-right font-normal">This unit</th>
                      <th className="micro-label pb-2 text-right font-normal">Fleet median</th>
                      <th className="micro-label pb-2 text-right font-normal">Fleet mean</th>
                      <th className="micro-label pb-2 text-right font-normal">Percentile</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.comparisons.map((comparison) => (
                      <tr key={comparison.field} className="border-b" style={{ borderColor: 'var(--edge)' }}>
                        <td className="py-1.5">{comparison.label}</td>
                        <td className="numeral py-1.5 text-right">
                          {formatNumber(comparison.value, comparison.value % 1 === 0 ? 0 : 3)}
                        </td>
                        <td className="numeral py-1.5 text-right" style={{ color: 'var(--ink-faint)' }}>
                          {formatNumber(comparison.fleetMedian, 2)}
                        </td>
                        <td className="numeral py-1.5 text-right" style={{ color: 'var(--ink-faint)' }}>
                          {formatNumber(comparison.fleetMean, 2)}
                        </td>
                        <td className="numeral py-1.5 text-right">
                          {formatOrdinal(comparison.percentile)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>

            {/* --------------------------------------------- all fields */}
            <Panel label="All Fields" note="Hover a label for the original CSV header.">
              <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
                {COLUMN_META.map((meta) => (
                  <div
                    key={meta.field}
                    className="flex items-baseline justify-between gap-2 border-b py-1"
                    style={{ borderColor: 'var(--edge)' }}
                  >
                    <span
                      className="text-[11px]"
                      style={{ color: 'var(--ink-faint)' }}
                      title={`Original header: ${meta.originalHeader}`}
                    >
                      {meta.label}
                      {meta.unit !== null && (
                        <span className="ml-1 text-[9px]">({meta.unit})</span>
                      )}
                    </span>
                    <span className="numeral text-[11px]">{fieldValue(t, meta.field)}</span>
                  </div>
                ))}
              </div>

              {t.kmLtSuspect && (
                <div className="mt-3">
                  <DataQualityNote>
                    km of network LT is {formatNumber(t.kmLt, 2)} km, far above the 1,000 km
                    plausibility limit. This looks like a decimal-separator artifact. The raw value
                    is kept and the column is excluded from the risk score.
                  </DataQualityNote>
                </div>
              )}
              {t.isDuplicate && (
                <div className="mt-2">
                  <DataQualityNote>
                    This row is identical to at least one other row. The dataset has no ID column,
                    so it is flagged rather than removed.
                  </DataQualityNote>
                </div>
              )}
            </Panel>

            {/* ------------------------------------------ simulated panel */}
            <SimulatedSensorPanel transformerId={t.id} mode={mode} />
          </div>
        );
      }}
    </QueryState>
  );
}
