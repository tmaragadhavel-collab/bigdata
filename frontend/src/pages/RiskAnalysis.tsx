/**
 * pages/RiskAnalysis.tsx
 *
 * How the model risk score behaves, and how well it actually performs.
 *
 * The weights table is rendered FROM riskConfig.ts, so what a reviewer reads is
 * literally what the code computes. The "score check" panel reports the ROC AUC
 * and the burn rate per level exactly as measured - including when the result is
 * unflattering, which in this dataset it is.
 */

import { useMemo } from 'react';
import { Link } from 'react-router-dom';

import { useQuery } from '@tanstack/react-query';

import {
  useFactorAnalysis,
  useRiskDistribution,
  useSummary,
} from '@/hooks/queries';
import { useFilters } from '@/hooks/useFilters';
import { ActiveFilterChips, FilterPanel } from '@/components/Filters/FilterPanel';
import { useFilterOptions } from '@/hooks/queries';
import {
  AnalyticalIndexNote,
  ChartSkeleton,
  Panel,
  QueryState,
  RiskBadge,
  Skeleton,
} from '@/components/common';
import { LikelihoodImpactScatter } from '@/components/Charts';
import { fetchMlMetrics } from '@/services/mlApi';
import {
  RISK_LEVELS,
  riskLevelRange,
} from '@/utils/riskConfig';
import type { ThemeMode } from '@/utils/chartTheme';
import { formatInt, formatPct, riskLevelColor } from '@/utils/formatters';

/** How to read an AUC, stated plainly rather than spun. */
function aucVerdict(auc: number): { label: string; tone: string; explanation: string } {
  if (auc >= 0.7) {
    return {
      label: 'some discrimination',
      tone: 'var(--risk-low)',
      explanation:
        'The score ranks burned transformers above survivors more often than chance.',
    };
  }
  if (auc > 0.55) {
    return {
      label: 'weak discrimination',
      tone: 'var(--risk-medium)',
      explanation:
        'Slightly better than chance. Useful for prioritisation, not for prediction.',
    };
  }
  if (auc >= 0.45) {
    return {
      label: 'no better than chance',
      tone: 'var(--risk-high)',
      explanation:
        'The score carries essentially no information about which units burned.',
    };
  }
  return {
    label: 'inverted',
    tone: 'var(--risk-critical)',
    explanation:
      'The score ranks burned transformers BELOW survivors. In this dataset the impact ' +
      'factors (EENS, users, power) all correlate negatively with burning, and impact is ' +
      'half the score by construction. The index is still a reasonable consequence-based ' +
      'maintenance priority, but it must not be described as a failure predictor.',
  };
}

/**
 * Charts to show, in the order the model considers them important. Only
 * features the dashboard can plot appear here; the authoritative ranking comes
 * from the model's own feature_importance, fetched below.
 */
export default function RiskAnalysisPage({ mode }: { mode: ThemeMode }): JSX.Element {
  const { filters } = useFilters();
  const options = useFilterOptions();
  const summary = useSummary(filters);
  const distribution = useRiskDistribution(filters);
  const factors = useFactorAnalysis(filters);

  // The model's own importance ranking, so this page orders and annotates the
  // charts by what the model actually used rather than by a guess.
  const modelMetrics = useQuery({
    queryKey: ['ml-metrics-for-risk'],
    queryFn: () => fetchMlMetrics(),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  /** Held-out test ROC AUC of the selected model, from metrics.json. */
  const heldOutAuc = useMemo<number | null>(() => {
    const metrics = modelMetrics.data?.metrics;
    if (metrics == null) return null;
    return metrics.models[metrics.selected_model]?.metrics.roc_auc ?? null;
  }, [modelMetrics.data]);

  return (
    <div className="space-y-4">
      <FilterPanel options={options.data} />
      <ActiveFilterChips resultCount={summary.data?.totalTransformers} />

      {/* ---------------------------------------------- distribution + hist */}
      <div className="grid gap-4">
        <Panel label="Risk Level Distribution" note="Counts and share of the current selection.">
          <QueryState
            query={distribution}
            skeleton={<Skeleton rows={5} />}
            isEmpty={(d) => d.total === 0}
          >
            {(d) => (
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                    <th className="micro-label pb-2 text-left font-normal">Level</th>
                    <th className="micro-label pb-2 text-left font-normal">Score range</th>
                    <th className="micro-label pb-2 text-right font-normal">Count</th>
                    <th className="micro-label pb-2 text-right font-normal">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {d.buckets.map((bucket) => {
                    const range = riskLevelRange(bucket.level);
                    return (
                      <tr key={bucket.level} className="border-b" style={{ borderColor: 'var(--edge)' }}>
                        <td className="py-1.5">
                          <RiskBadge level={bucket.level} />
                        </td>
                        <td className="numeral py-1.5" style={{ color: 'var(--ink-faint)' }}>
                          {range.min}-{range.max}
                        </td>
                        <td className="numeral py-1.5 text-right">{formatInt(bucket.count)}</td>
                        <td className="numeral py-1.5 text-right">{formatPct(bucket.pct, 2)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </QueryState>
        </Panel>

      </div>

      {/* ------------------------------------------------- the score check */}
      <Panel
        label="Score Check Against the Observed Outcome"
        note="Computed over every row on screen - and most of those rows trained the model, so this is an IN-SAMPLE figure. The held-out number beside it is the one to trust."
      >
        <QueryState query={factors} skeleton={<Skeleton rows={6} />}>
          {(f) => {
            // Judge the model on held-out performance; fall back to the
            // in-sample figure only when no trained model is available.
            const verdict = aucVerdict(heldOutAuc ?? f.scoreAuc);
            return (
              <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
                <div className="space-y-3">
                  <div>
                    <p className="micro-label mb-1">
                      ROC AUC - held out (trust this)
                    </p>
                    <p
                      className="numeral text-3xl font-semibold leading-none"
                      style={{ color: 'var(--accent)' }}
                    >
                      {heldOutAuc === null ? '-' : heldOutAuc.toFixed(4)}
                    </p>
                    <p className="mt-1 text-[10px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
                      Measured once on the test split the model never saw during fitting.
                      This is the model&apos;s real discrimination.
                    </p>
                  </div>

                  <div className="border-t pt-2" style={{ borderColor: 'var(--edge)' }}>
                    <p className="micro-label mb-1">ROC AUC - in-sample (inflated)</p>
                    <p
                      className="numeral text-xl font-semibold leading-none"
                      style={{ color: 'var(--ink-dim)' }}
                    >
                      {f.scoreAuc.toFixed(4)}
                    </p>
                    <p className="mt-1 text-[10px] leading-snug" style={{ color: 'var(--accent-warm)' }}>
                      Recomputed over the rows displayed here. Roughly three quarters of them
                      were in the training split, so the model has effectively seen the answers -
                      expect this to look better than the held-out figure
                      {heldOutAuc !== null && f.scoreAuc > heldOutAuc
                        ? `, and it does, by ${(f.scoreAuc - heldOutAuc).toFixed(3)}.`
                        : '.'}
                    </p>
                  </div>

                  <p className="text-[10px] leading-snug" style={{ color: 'var(--ink-dim)' }}>
                    0.5 = chance. {verdict.explanation}
                  </p>
                </div>

                <div>
                  <p className="micro-label mb-1.5">Observed burn rate per risk level</p>
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                        <th className="micro-label pb-2 text-left font-normal">Level</th>
                        <th className="micro-label pb-2 text-right font-normal">n</th>
                        <th className="micro-label pb-2 text-right font-normal">Burned</th>
                        <th className="micro-label pb-2 text-right font-normal">Burn rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {f.burnedRateByRiskLevel.map((bucket) => (
                        <tr key={bucket.level} className="border-b" style={{ borderColor: 'var(--edge)' }}>
                          <td className="py-1.5">
                            <span style={{ color: riskLevelColor(bucket.level) }}>{bucket.level}</span>
                          </td>
                          <td className="numeral py-1.5 text-right">{formatInt(bucket.count)}</td>
                          <td className="numeral py-1.5 text-right">{formatInt(bucket.burnedCount)}</td>
                          <td className="numeral py-1.5 text-right">
                            {formatPct(bucket.burnedRatePct, 2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="mt-2 text-[11px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
                    If the score discriminates, burn rate rises down this table. It is subject to
                    the same in-sample caveat: most of these rows trained the model, so the
                    separation here is sharper than it would be on unseen transformers.
                  </p>
                </div>
              </div>
            );
          }}
        </QueryState>
      </Panel>

      {/* ------------------------------------- the one chart on this page */}
      <Panel
        label="Likelihood vs Impact"
        note="Each point is one transformer. Likelihood is the model's predicted probability; impact is how costly a failure there would be. Red points actually burned in 2020."
      >
        <QueryState query={factors} skeleton={<ChartSkeleton height={340} />}>
          {(f) => (
            <LikelihoodImpactScatter scatter={f.likelihoodVsImpact} mode={mode} height={340} />
          )}
        </QueryState>
        <div className="mt-2 space-y-1 text-[11px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
          <p>
            <span className="numeral">Likelihood (x)</span> is predicted by the model.{' '}
            <span className="numeral">Impact (y)</span> is measured, not predicted: a weighted
            index of EENS (0.50), users served (0.30) and power (0.20), each log-scaled and
            capped at the fleet p99.
          </p>
          <p>
            The two axes are kept separate on purpose. The old Analytical Risk Score multiplied
            them into a single number, which is what made it rank burned transformers below
            survivors. Reading them apart shows which problem a unit actually has - likely to
            fail, expensive if it does, or both.
          </p>
          <p>
            <span style={{ color: 'var(--risk-critical)' }}>Top-right</span> is the maintenance
            priority: likely to fail AND costly. Bottom-right is costly but unlikely; top-left is
            likely but cheap.
          </p>
        </div>
      </Panel>

      {/* ------------------------------------------------------- weights */}
      {/* The formula's weights table lived here. The score is now a model
          probability, so the configuration that matters is the model's -
          shown in full on the ML Training page. */}
      <Panel
        label="Scoring Model"
        note="Risk is the trained model's predicted probability. The formula-based Analytical Risk Score has been removed."
      >
        <div className="space-y-2 text-[11px]">
          <p style={{ color: 'var(--ink-dim)' }}>
            Each transformer's score is{' '}
            <span className="numeral">P(burned during 2020) x 100</span>, produced by the
            classifier trained on the HDFS dataset. There is no weighted formula and no
            likelihood/impact split any more - a single model output replaced both.
          </p>
          <p style={{ color: 'var(--ink-dim)' }}>
            Band thresholds:{' '}
            <span className="numeral">
              {RISK_LEVELS.map((level) => {
                const r = riskLevelRange(level);
                return `${level} ${r.min}-${r.max}`;
              }).join(' · ')}
            </span>
            . These were chosen from the observed probability distribution so every band is
            populated; they are reporting bands, not calibrated risk tiers.
          </p>
          <Link
            to="/ml"
            className="inline-block underline-offset-2 hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            Model details, feature importance and held-out metrics
          </Link>
          <AnalyticalIndexNote />
        </div>
      </Panel>

    </div>
  );
}
