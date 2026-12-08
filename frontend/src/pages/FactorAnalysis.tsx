/**
 * pages/FactorAnalysis.tsx
 *
 * Two deliberately separated questions:
 *
 *   1. How does each factor relate to the SCORE?  (partly circular - the
 *      factors are inputs to the score, so correlation is expected)
 *   2. How does each factor relate to the OBSERVED OUTCOME, `burned`?  (the
 *      honest question, and in this dataset the answers are weak)
 *
 * Keeping them apart is the whole point of the page: a strong r against the
 * score proves nothing about failure prediction.
 */

import {
  useFactorAnalysis,
  useFailureStatistics,
  useFilterOptions,
  useSummary,
} from '@/hooks/queries';
import { useFilters } from '@/hooks/useFilters';
import { ActiveFilterChips, FilterPanel } from '@/components/Filters/FilterPanel';
import { ChartSkeleton, DataQualityNote, Panel, QueryState, Skeleton } from '@/components/common';
import { FactorScatter } from '@/components/Charts/FactorScatter';
import { BurnRateBars } from '@/components/Charts';
import { columnLabel } from '@/data/columnMeta';
import type { ThemeMode } from '@/utils/chartTheme';
import { formatCorrelation, formatInt, formatPct } from '@/utils/formatters';

/** The six scatter plots, matching the keys analyticsService produces. */
const SCATTERS: readonly { field: string; logX: boolean }[] = [
  { field: 'burningRate', logX: false },
  { field: 'power', logX: true },
  { field: 'eens', logX: true },
  { field: 'users', logX: true },
  { field: 'ddtMax', logX: false },
  { field: 'criticality', logX: false },
];

/** Strength wording tied to |r| thresholds, so nothing is overstated. */
function strength(r: number): { label: string; tone: string } {
  const abs = Math.abs(r);
  if (abs >= 0.5) return { label: 'strong', tone: 'var(--risk-low)' };
  if (abs >= 0.3) return { label: 'moderate', tone: 'var(--risk-medium)' };
  if (abs >= 0.1) return { label: 'weak', tone: 'var(--risk-high)' };
  return { label: 'negligible', tone: 'var(--ink-faint)' };
}

export default function FactorAnalysisPage({ mode }: { mode: ThemeMode }): JSX.Element {
  const { filters } = useFilters();
  const options = useFilterOptions();
  const summary = useSummary(filters);
  const factors = useFactorAnalysis(filters);
  const failures = useFailureStatistics(filters);

  return (
    <div className="space-y-4">
      <FilterPanel options={options.data} />
      <ActiveFilterChips resultCount={summary.data?.totalTransformers} />

      {/* -------------------------------------------- scatter vs the score */}
      <Panel
        label="Risk Factors vs Model Risk Score"
        note="Correlation here is partly by construction: these factors are inputs to the model. Treat it as a sanity check on what the model keyed on, not as evidence about failures."
      >
        <QueryState query={factors} skeleton={<ChartSkeleton height={240} />}>
          {(f) => (
            <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
              {SCATTERS.map(({ field, logX }) => {
                const scatter = f.scatters[field];
                if (scatter === undefined) return null;
                const correlation = f.correlations.find((c) => c.field === field);
                return (
                  <div key={field}>
                    <p className="micro-label mb-1">{columnLabel(field)}</p>
                    <FactorScatter
                      scatter={scatter}
                      mode={mode}
                      xLabel={columnLabel(field)}
                      logX={logX}
                      isScoreInput={correlation?.isScoreInput ?? false}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </QueryState>
      </Panel>

      {/* ------------------------------------- observed relationship panel */}
      <Panel
        label="Observed Relationship with Burned 2020"
        note="Point-biserial correlation against the real outcome. This is the honest question, and the answers here are weak."
      >
        <QueryState query={factors} skeleton={<Skeleton rows={8} />}>
          {(f) => {
            const ranked = [...f.correlations].sort(
              (a, b) => Math.abs(b.rWithBurned) - Math.abs(a.rWithBurned),
            );
            const strongest = ranked[0];
            return (
              <div className="space-y-3">
                {strongest !== undefined && (
                  <p className="text-[11px] leading-snug" style={{ color: 'var(--ink-dim)' }}>
                    The strongest association in the current selection is{' '}
                    <span className="numeral">{strongest.label}</span> at{' '}
                    <span className="numeral">{formatCorrelation(strongest.rWithBurned)}</span> -{' '}
                    {strength(strongest.rWithBurned).label}. No feature in this dataset comes
                    close to the strength needed for reliable failure prediction.
                  </p>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                        <th className="micro-label pb-2 text-left font-normal">Factor</th>
                        <th className="micro-label px-3 pb-2 text-right font-normal">r vs burned</th>
                        <th className="micro-label pb-2 text-left font-normal">Strength</th>
                        <th className="micro-label px-3 pb-2 text-right font-normal">r vs score</th>
                        <th className="micro-label pb-2 text-left font-normal">Score input?</th>
                        <th className="micro-label pb-2 text-right font-normal">n</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ranked.map((correlation) => {
                        const s = strength(correlation.rWithBurned);
                        return (
                          <tr
                            key={correlation.field}
                            className="border-b"
                            style={{ borderColor: 'var(--edge)' }}
                          >
                            <td className="py-1.5">{correlation.label}</td>
                            <td
                              className="numeral px-3 py-1.5 text-right"
                              style={{ color: s.tone }}
                            >
                              {formatCorrelation(correlation.rWithBurned)}
                            </td>
                            <td className="py-1.5" style={{ color: s.tone }}>
                              {s.label}
                            </td>
                            <td className="numeral px-3 py-1.5 text-right" style={{ color: 'var(--ink-dim)' }}>
                              {formatCorrelation(correlation.rWithRiskScore)}
                            </td>
                            <td className="py-1.5" style={{ color: 'var(--ink-faint)' }}>
                              {correlation.isScoreInput ? 'yes - circular' : 'no'}
                            </td>
                            <td className="numeral py-1.5 text-right" style={{ color: 'var(--ink-faint)' }}>
                              {formatInt(correlation.n)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          }}
        </QueryState>
      </Panel>

      {/* ------------------------------------------- self-protection panel */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          label="Self Protection: Observed Burn Rate"
          note="Shown on its own because the measured direction contradicts the assumption used in the score."
        >
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={200} />}
            isEmpty={(f) => f.bySelfProtection.length === 0}
          >
            {(f) => {
              const unprotected = f.bySelfProtection.find((b) => b.label.startsWith('Not'));
              const protectedUnits = f.bySelfProtection.find((b) => !b.label.startsWith('Not'));
              const ratio =
                unprotected !== undefined &&
                protectedUnits !== undefined &&
                unprotected.burnedRatePct > 0
                  ? protectedUnits.burnedRatePct / unprotected.burnedRatePct
                  : null;

              return (
                <div className="space-y-2">
                  <BurnRateBars
                    buckets={f.bySelfProtection}
                    mode={mode}
                    fleetRate={f.burnedRatePct}
                  />
                  {ratio !== null && ratio > 1.2 && (
                    <DataQualityNote>
                      Self-protected units burned at {formatPct(protectedUnits?.burnedRatePct ?? 0, 2)}{' '}
                      versus {formatPct(unprotected?.burnedRatePct ?? 0, 2)} for unprotected ones -
                      about {ratio.toFixed(1)}x MORE, the opposite of the engineering assumption.
                      The score currently treats protection as risk-reducing. The direction is
                      configurable in riskConfig.ts; decide with this evidence in view.
                    </DataQualityNote>
                  )}
                </div>
              );
            }}
          </QueryState>
        </Panel>

        <Panel
          label="Burn Rate by Criticality"
          note="The other binary engineering flag used by the score."
        >
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={200} />}
            isEmpty={(f) => f.byCriticality.length === 0}
          >
            {(f) => (
              <BurnRateBars buckets={f.byCriticality} mode={mode} fleetRate={f.burnedRatePct} />
            )}
          </QueryState>
        </Panel>
      </div>

      {/* --------------------------------------------- bucketed burn rates */}
      <Panel
        label="Burn Rate by Feature Bucket"
        note="Continuous features are split into quintiles; binary and discrete features use their actual values."
      >
        <QueryState query={factors} skeleton={<Skeleton rows={8} />}>
          {(f) => (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {f.correlations
                .filter((c) => c.buckets.length > 1)
                .slice(0, 9)
                .map((correlation) => (
                  <div key={correlation.field}>
                    <p className="micro-label mb-1.5">
                      {correlation.label}{' '}
                      <span style={{ color: 'var(--ink-faint)' }}>
                        r = {formatCorrelation(correlation.rWithBurned)}
                      </span>
                    </p>
                    <ul className="space-y-1">
                      {correlation.buckets.map((bucket) => (
                        <li
                          key={bucket.label}
                          className="flex items-center justify-between gap-2 text-[10px]"
                        >
                          <span className="numeral truncate" style={{ color: 'var(--ink-dim)' }}>
                            {bucket.label}
                          </span>
                          <span className="flex items-center gap-1.5">
                            <span className="numeral" style={{ color: 'var(--ink-faint)' }}>
                              n={formatInt(bucket.count)}
                            </span>
                            <span
                              className="numeral"
                              style={{
                                color: bucket.lowSample ? 'var(--accent-warm)' : 'var(--ink)',
                              }}
                            >
                              {formatPct(bucket.burnedRatePct, 2)}
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
            </div>
          )}
        </QueryState>
      </Panel>
    </div>
  );
}
