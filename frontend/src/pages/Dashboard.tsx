/**
 * pages/Dashboard.tsx
 *
 * The main operations view. Every number and every mark on this page is computed
 * from the current filter selection - nothing is hardcoded, and nothing implies a
 * trend over time, because the dataset has no time axis.
 */

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  Boxes,
  Flame,
  Gauge,
  ShieldAlert,
  Users,
  Zap,
  ZapOff,
} from 'lucide-react';

import {
  useFailureStatistics,
  useFilterOptions,
  useRiskDistribution,
  useSegmentStatistics,
  useSummary,
  useTopRisk,
} from '@/hooks/queries';
import { useFilters } from '@/hooks/useFilters';
import { ActiveFilterChips, FilterPanel } from '@/components/Filters/FilterPanel';
import { StatCard } from '@/components/Dashboard/StatCard';
import { InspectTransformer } from '@/components/Dashboard/InspectTransformer';
import { RiskGauge } from '@/components/Risk/RiskGauge';
import { TopRiskTable } from '@/components/Tables/RankingTable';
import {
  BurnRateBars,
  CountBars,
  LowSampleCaption,
  OutcomeDonut,
  RiskDonut,
  ScoreHistogramArea,
  SegmentBars,
} from '@/components/Charts';
import { ChartSkeleton, Panel, QueryState, Skeleton } from '@/components/common';
import type { ThemeMode } from '@/utils/chartTheme';
import {
  formatCompact,
  formatInt,
  formatNumber,
  formatPct,
} from '@/utils/formatters';

export default function DashboardPage({ mode }: { mode: ThemeMode }): JSX.Element {
  const { filters, applyNow } = useFilters();

  const summary = useSummary(filters);
  const distribution = useRiskDistribution(filters);
  const failures = useFailureStatistics(filters);
  const segments = useSegmentStatistics(filters);
  const topRisk = useTopRisk(filters, 10);
  const options = useFilterOptions();

  // Stable key order so a colour always means the same client type, even when
  // a filter changes which types are present.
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

      {/* ------------------------------------------------------- KPI cards */}
      <QueryState
        query={summary}
        skeleton={
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="panel p-3">
                <Skeleton rows={3} height={12} />
              </div>
            ))}
          </div>
        }
      >
        {(s) => (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Total Transformers"
              value={formatInt(s.totalTransformers)}
              explanation={`${formatInt(s.fleetTotal)} records served from Parquet in HDFS.`}
              icon={<Boxes size={16} />}
              comparison={{ kind: 'share', part: s.totalTransformers, whole: s.fleetTotal, label: 'of loaded fleet' }}
            />
            <StatCard
              label="High Risk"
              value={formatInt(s.highRiskCount)}
              explanation={`HIGH + CRITICAL levels. ${formatInt(s.criticalCount)} are CRITICAL.`}
              icon={<ShieldAlert size={16} />}
              accent="var(--risk-high)"
              comparison={{ kind: 'share', part: s.highRiskCount, whole: s.totalTransformers, label: 'of selection' }}
            />
            <StatCard
              label="Burned Transformers"
              value={formatInt(s.burnedCount)}
              explanation={`Observed 2020 outcome. Burn rate ${formatPct(s.burnedRatePct, 2)}.`}
              icon={<Flame size={16} />}
              accent="var(--risk-critical)"
              comparison={{ kind: 'vs-fleet', current: s.burnedRatePct, baseline: s.fleet.burnedRatePct }}
            />
            <StatCard
              label="Average Power"
              value={formatNumber(s.avgPower, 1)}
              unit="kVA"
              explanation={`Median ${formatNumber(s.medianPower, 0)} kVA. Most of the fleet sits at standard ratings.`}
              icon={<Zap size={16} />}
              comparison={{ kind: 'vs-fleet', current: s.avgPower, baseline: s.fleet.avgPower }}
            />
            <StatCard
              label="Total Users Served"
              value={formatCompact(s.totalUsers)}
              explanation={`Customers supplied by the selection. Mean ${formatNumber(s.avgUsers, 1)} per transformer.`}
              icon={<Users size={16} />}
              comparison={{ kind: 'share', part: s.totalUsers, whole: s.fleet.totalUsers, label: 'of fleet users' }}
            />
            <StatCard
              label="Total EENS"
              value={formatCompact(s.totalEens)}
              unit="kWh"
              explanation={`Energy not supplied. Median ${formatInt(s.medianEens)} kWh - the distribution is heavily right-skewed.`}
              icon={<ZapOff size={16} />}
              comparison={{ kind: 'share', part: s.totalEens, whole: s.fleet.totalEens, label: 'of fleet EENS' }}
            />
            <StatCard
              label="Average Burning Rate"
              value={formatNumber(s.avgBurningRate, 3)}
              unit="fail/yr"
              explanation={`${formatPct(s.zeroBurningRatePct, 1)} of the selection has a burning rate of exactly 0.`}
              icon={<Activity size={16} />}
              comparison={{ kind: 'vs-fleet', current: s.avgBurningRate, baseline: s.fleet.avgBurningRate }}
            />
            <StatCard
              label="Average Model Risk"
              value={formatNumber(s.avgRiskScore, 1)}
              unit="/100"
              explanation={`Median ${formatNumber(s.medianRiskScore, 1)}, P90 ${formatNumber(s.p90RiskScore, 1)}. Model probability, uncalibrated.`}
              icon={<Gauge size={16} />}
              comparison={{ kind: 'vs-fleet', current: s.avgRiskScore, baseline: s.fleet.avgRiskScore }}
            />
          </div>
        )}
      </QueryState>

      {/* --------------------------------------------------- inspect panel */}
      <InspectTransformer />

      {/* ------------------------------------------- gauge + donut + top 10 */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel label="Transformer Risk Index">
          <QueryState query={summary} skeleton={<ChartSkeleton height={220} />}>
            {(s) => (
              <RiskGauge
                meanScore={s.avgRiskScore}
                p90Score={s.p90RiskScore}
                sampleSize={s.totalTransformers}
              />
            )}
          </QueryState>
        </Panel>

        <Panel
          label="Risk Distribution"
          note="Click a level to filter the whole dashboard."
        >
          <QueryState
            query={distribution}
            skeleton={<ChartSkeleton height={220} />}
            isEmpty={(d) => d.total === 0}
          >
            {(d) => (
              <RiskDonut
                buckets={d.buckets}
                total={d.total}
                mode={mode}
                activeLevel={filters.riskLevels?.length === 1 ? filters.riskLevels[0] : undefined}
                onSelectLevel={(level) =>
                  applyNow({
                    ...filters,
                    riskLevels:
                      filters.riskLevels?.length === 1 && filters.riskLevels[0] === level
                        ? undefined
                        : [level],
                  })
                }
              />
            )}
          </QueryState>
        </Panel>

        <Panel
          label="Top 10 Highest-Risk Transformers"
          actions={
            <Link
              to="/transformers"
              className="text-[11px] underline-offset-2 hover:underline"
              style={{ color: 'var(--accent)' }}
            >
              Full ranking
            </Link>
          }
        >
          <QueryState
            query={topRisk}
            skeleton={<Skeleton rows={6} />}
            isEmpty={(rows) => rows.length === 0}
          >
            {(rows) => <TopRiskTable rows={rows} />}
          </QueryState>
        </Panel>
      </div>

      {/* ------------------------------------------- score distribution area */}
      <Panel
        label="Risk Score Distribution"
        note="Distribution across the selection. The x axis is SCORE, not time - this dataset has no timestamps, so no trend over time can be drawn."
      >
        <QueryState
          query={distribution}
          skeleton={<ChartSkeleton height={200} />}
          isEmpty={(d) => d.total === 0}
        >
          {(d) => (
            <ScoreHistogramArea
              bins={d.histogram}
              mode={mode}
              meanScore={summary.data?.avgRiskScore}
            />
          )}
        </QueryState>
      </Panel>

      {/* --------------------------------------------- failure analysis grid */}
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Panel label="Burn Rate by Location" note="Location is binary with undocumented meaning.">
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={220} />}
            isEmpty={(f) => f.total === 0}
          >
            {(f) => (
              <>
                <BurnRateBars buckets={f.byLocation} mode={mode} fleetRate={f.burnedRatePct} />
                <LowSampleCaption />
              </>
            )}
          </QueryState>
        </Panel>

        <Panel label="Burning Rate Distribution" note="Discrete steps of 0.2, with n per value.">
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={220} />}
            isEmpty={(f) => f.total === 0}
          >
            {(f) => <CountBars buckets={f.byBurningRate} mode={mode} height={220} />}
          </QueryState>
        </Panel>

        <Panel label="Burn Rate by Criticality">
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={220} />}
            isEmpty={(f) => f.total === 0}
          >
            {(f) => (
              <BurnRateBars buckets={f.byCriticality} mode={mode} fleetRate={f.burnedRatePct} />
            )}
          </QueryState>
        </Panel>

        <Panel label="Burned vs Not Burned">
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={190} />}
            isEmpty={(f) => f.total === 0}
          >
            {(f) => (
              <OutcomeDonut burned={f.burnedCount} notBurned={f.notBurnedCount} mode={mode} />
            )}
          </QueryState>
        </Panel>

        <Panel
          label="Burn Rate by Power Range"
          note="Upper bound inclusive. Faded bars are low-sample groups."
        >
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={220} />}
            isEmpty={(f) => f.total === 0}
          >
            {(f) => (
              <>
                {/* Horizontal: the band names are too long to sit under a
                    vertical axis without rotating and overflowing the panel. */}
                <BurnRateBars
                  buckets={f.byPowerRange}
                  mode={mode}
                  fleetRate={f.burnedRatePct}
                  height={240}
                  horizontal
                />
                <LowSampleCaption />
              </>
            )}
          </QueryState>
        </Panel>

        <Panel
          label="Burn Rate by Self Protection"
          note="Shown because the observed direction contradicts the engineering assumption used in the score."
        >
          <QueryState
            query={failures}
            skeleton={<ChartSkeleton height={220} />}
            isEmpty={(f) => f.total === 0}
          >
            {(f) => (
              <BurnRateBars buckets={f.bySelfProtection} mode={mode} fleetRate={f.burnedRatePct} />
            )}
          </QueryState>
        </Panel>
      </div>

      {/* ------------------------------------------------- segment breakdown */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel label="Fleet by Client Type" note="Share of the current selection.">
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
                metric="count"
              />
            )}
          </QueryState>
        </Panel>

        <Panel label="Fleet by Installation Type" note="Raw source labels, shown unchanged.">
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
                metric="count"
              />
            )}
          </QueryState>
        </Panel>
      </div>
    </div>
  );
}
