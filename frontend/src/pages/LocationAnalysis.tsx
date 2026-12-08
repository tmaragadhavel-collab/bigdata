/**
 * pages/LocationAnalysis.tsx
 *
 * Segment analysis. "Location" in this dataset is a binary flag with
 * undocumented meaning, so it alone is not an interesting geography - the page
 * therefore analyses Location, Client Type and Installation Type together, plus
 * the Client x Installation cross tab.
 */

import { useMemo, useState } from 'react';

import {
  useFilterOptions,
  useSegmentStatistics,
  useSummary,
} from '@/hooks/queries';
import { useFilters } from '@/hooks/useFilters';
import { ActiveFilterChips, FilterPanel } from '@/components/Filters/FilterPanel';
import { ChartSkeleton, LowSampleTag, Panel, QueryState, Skeleton } from '@/components/common';
import { SegmentBars } from '@/components/Charts';
import { Heatmap, type HeatmapMetric } from '@/components/Charts/Heatmap';
import { LOW_SAMPLE_THRESHOLD } from '@/utils/riskConfig';
import type { SegmentStat } from '@/types/transformer';
import type { ThemeMode } from '@/utils/chartTheme';
import { formatCompact, formatInt, formatNumber, formatPct } from '@/utils/formatters';

function SegmentTable({
  segments,
  fleetBurnRate,
}: {
  segments: readonly SegmentStat[];
  fleetBurnRate: number;
}): JSX.Element {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[11px]">
        <thead>
          <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
            <th className="micro-label pb-2 text-left font-normal">Segment</th>
            <th className="micro-label pb-2 text-right font-normal">Total</th>
            <th className="micro-label pb-2 text-right font-normal">High risk</th>
            <th className="micro-label pb-2 text-right font-normal">Critical</th>
            <th className="micro-label pb-2 text-right font-normal">Burned</th>
            <th className="micro-label pb-2 text-right font-normal">Burn rate</th>
            <th className="micro-label pb-2 text-right font-normal">Avg risk</th>
            <th className="micro-label pb-2 text-right font-normal">Users</th>
            <th className="micro-label pb-2 text-right font-normal">EENS</th>
          </tr>
        </thead>
        <tbody>
          {segments.map((segment) => {
            const elevated = segment.burnedRatePct >= 2 * fleetBurnRate && !segment.lowSample;
            return (
              <tr key={segment.key} className="border-b" style={{ borderColor: 'var(--edge)' }}>
                <td className="max-w-[200px] truncate py-1.5" title={segment.label}>
                  <span className="flex items-center gap-1.5">
                    {segment.label}
                    {segment.lowSample && <LowSampleTag n={segment.count} />}
                  </span>
                </td>
                <td className="numeral py-1.5 text-right">{formatInt(segment.count)}</td>
                <td className="numeral py-1.5 text-right">{formatInt(segment.highRiskCount)}</td>
                <td className="numeral py-1.5 text-right">{formatInt(segment.criticalCount)}</td>
                <td className="numeral py-1.5 text-right">{formatInt(segment.burnedCount)}</td>
                <td
                  className="numeral py-1.5 text-right"
                  style={{ color: elevated ? 'var(--risk-critical)' : undefined }}
                  title={elevated ? 'At least 2x the fleet burn rate' : undefined}
                >
                  {formatPct(segment.burnedRatePct, 2)}
                </td>
                <td className="numeral py-1.5 text-right">
                  {formatNumber(segment.avgRiskScore, 1)}
                </td>
                <td className="numeral py-1.5 text-right">{formatCompact(segment.totalUsers)}</td>
                <td className="numeral py-1.5 text-right">{formatCompact(segment.totalEens)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function LocationAnalysisPage({ mode }: { mode: ThemeMode }): JSX.Element {
  const { filters } = useFilters();
  const options = useFilterOptions();
  const summary = useSummary(filters);
  const segments = useSegmentStatistics(filters);
  const [metric, setMetric] = useState<HeatmapMetric>('avgRiskScore');

  const clientKeys = useMemo(
    () => (options.data?.clientTypes ?? []).slice().sort(),
    [options.data],
  );
  const installKeys = useMemo(
    () => (options.data?.installationTypes ?? []).slice().sort(),
    [options.data],
  );

  return (
    <div className="space-y-4">
      <FilterPanel options={options.data} />
      <ActiveFilterChips resultCount={summary.data?.totalTransformers} />

      {/* ------------------------------------------------ segment charts */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel label="By Location" note="Binary flag; meaning is undocumented in the source.">
          <QueryState
            query={segments}
            skeleton={<Skeleton rows={4} />}
            isEmpty={(s) => s.byLocation.length === 0}
          >
            {(s) => (
              <SegmentBars
                segments={s.byLocation}
                total={summary.data?.totalTransformers ?? 0}
                mode={mode}
                stableKeys={s.byLocation.map((x) => x.key)}
                metric="burnedRatePct"
                limit={4}
              />
            )}
          </QueryState>
        </Panel>

        <Panel label="By Client Type" note="Burn rate per customer class.">
          <QueryState
            query={segments}
            skeleton={<Skeleton rows={6} />}
            isEmpty={(s) => s.byClientType.length === 0}
          >
            {(s) => (
              <SegmentBars
                segments={s.byClientType}
                total={summary.data?.totalTransformers ?? 0}
                mode={mode}
                stableKeys={clientKeys}
                metric="burnedRatePct"
                limit={9}
              />
            )}
          </QueryState>
        </Panel>

        <Panel label="By Installation Type" note="Raw source labels, unchanged.">
          <QueryState
            query={segments}
            skeleton={<Skeleton rows={6} />}
            isEmpty={(s) => s.byInstallationType.length === 0}
          >
            {(s) => (
              <SegmentBars
                segments={s.byInstallationType}
                total={summary.data?.totalTransformers ?? 0}
                mode={mode}
                stableKeys={installKeys}
                metric="burnedRatePct"
                limit={8}
              />
            )}
          </QueryState>
        </Panel>
      </div>

      {/* ----------------------------------------------------- heatmap */}
      <Panel
        label="Client Type x Installation Type"
        note={`Cells with n < 20 are greyed and excluded from the colour scale.`}
        actions={
          <div className="flex gap-1">
            {(
              [
                ['avgRiskScore', 'Avg risk'],
                ['burnedRatePct', 'Burn rate'],
                ['count', 'Count'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMetric(value)}
                aria-pressed={metric === value}
                className="rounded-sm border px-1.5 py-1 text-[10px]"
                style={{
                  borderColor: metric === value ? 'var(--accent)' : 'var(--edge-strong)',
                  color: metric === value ? 'var(--accent)' : 'var(--ink-dim)',
                }}
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        <QueryState
          query={segments}
          skeleton={<ChartSkeleton height={240} />}
          isEmpty={(s) => s.crossTab.length === 0}
        >
          {(s) => (
            <Heatmap
              cells={s.crossTab}
              rowKeys={s.byClientType.map((c) => c.key)}
              colKeys={s.byInstallationType.map((c) => c.key)}
              metric={metric}
              mode={mode}
            />
          )}
        </QueryState>
      </Panel>

      {/* -------------------------------------------- top risk segments */}
      <Panel
        label="Top 10 Highest-Risk Segments"
        note={`Ranked by average risk score, restricted to segments with n >= 20 so a one-unit group cannot top the list.`}
      >
        <QueryState query={segments} skeleton={<Skeleton rows={8} />}>
          {(s) => {
            const all = [
              ...s.byLocation.map((x) => ({ ...x, label: `Location: ${x.label}` })),
              ...s.byClientType.map((x) => ({ ...x, label: `Client: ${x.label}` })),
              ...s.byInstallationType.map((x) => ({ ...x, label: `Installation: ${x.label}` })),
            ]
              .filter((x) => x.count >= 20)
              .sort((a, b) => b.avgRiskScore - a.avgRiskScore)
              .slice(0, 10);

            if (all.length === 0) {
              return (
                <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
                  No segment in this selection has at least 20 transformers.
                </p>
              );
            }
            return <SegmentTable segments={all} fleetBurnRate={s.fleetBurnedRatePct} />;
          }}
        </QueryState>
      </Panel>

      {/* --------------------------------------------------- full tables */}
      <Panel
        label="All Segments"
        note={`Red burn rates are at least 2x the fleet rate. Groups below ${LOW_SAMPLE_THRESHOLD} rows are tagged low sample.`}
      >
        <QueryState query={segments} skeleton={<Skeleton rows={10} />}>
          {(s) => (
            <div className="space-y-4">
              {(
                [
                  ['By Location', s.byLocation],
                  ['By Client Type', s.byClientType],
                  ['By Installation Type', s.byInstallationType],
                ] as const
              ).map(([title, rows]) => (
                <div key={title}>
                  <p className="micro-label mb-1.5">{title}</p>
                  <SegmentTable segments={rows} fleetBurnRate={s.fleetBurnedRatePct} />
                </div>
              ))}
              <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
                Fleet burn rate in this selection: {formatPct(s.fleetBurnedRatePct, 2)}
              </p>
            </div>
          )}
        </QueryState>
      </Panel>
    </div>
  );
}
