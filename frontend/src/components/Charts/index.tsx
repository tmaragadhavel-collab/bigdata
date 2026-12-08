/**
 * components/Charts/index.tsx
 *
 * Every Recharts figure in the dashboard.
 *
 * Shared rules applied here (see utils/chartTheme.ts for the validated colours):
 *  - one axis per chart, never a dual y-scale
 *  - thin marks, 4px rounded data-ends anchored to the baseline
 *  - recessive grid and axes; data is the loudest thing on the panel
 *  - a tooltip on every chart; a legend whenever there are 2+ series
 *  - colour follows the entity, never its rank
 *  - no time axis anywhere: this dataset has no timestamps
 */

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Cell,
  Legend,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';

import type {
  BucketStat,
  HistogramBin,
  RiskDistributionBucket,
  RiskLevel,
  SampledScatter,
  SegmentStat,
} from '@/types/transformer';
import {
  BAR_RADIUS,
  BAR_RADIUS_HORIZONTAL,
  accentColor,
  axisInk,
  categoricalColor,
  outcomeColors,
  severityColor,
  tooltipStyle,
  type ThemeMode,
} from '@/utils/chartTheme';
import { formatInt, formatNumber, formatPct } from '@/utils/formatters';
import { LOW_SAMPLE_THRESHOLD } from '@/utils/riskConfig';

const AXIS_FONT = { fontSize: 10, fontFamily: 'IBM Plex Mono, monospace' };

function axisProps(mode: ThemeMode): Record<string, unknown> {
  const ink = axisInk(mode);
  return {
    tick: { ...AXIS_FONT, fill: ink.label },
    axisLine: { stroke: ink.axis },
    tickLine: false,
  };
}

/* ===================================================== risk donut (clickable) */

/**
 * Risk distribution donut. Clicking a slice sets the risk-level filter, which is
 * why each slice carries a cursor and a keyboard-reachable legend button.
 */
export function RiskDonut({
  buckets,
  total,
  mode,
  onSelectLevel,
  activeLevel,
}: {
  buckets: readonly RiskDistributionBucket[];
  total: number;
  mode: ThemeMode;
  onSelectLevel?: (level: RiskLevel) => void;
  activeLevel?: RiskLevel;
}): JSX.Element {
  const data = buckets.filter((b) => b.count > 0);

  return (
    <div className="flex flex-col gap-2">
      <div style={{ height: 190 }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={[...data]}
              dataKey="count"
              nameKey="level"
              innerRadius="58%"
              outerRadius="84%"
              paddingAngle={2}
              strokeWidth={0}
              isAnimationActive={false}
              onClick={(entry: unknown) => {
                const bucket = entry as { payload?: RiskDistributionBucket };
                if (bucket.payload !== undefined) onSelectLevel?.(bucket.payload.level);
              }}
            >
              {data.map((bucket) => (
                <Cell
                  key={bucket.level}
                  fill={severityColor(bucket.level, mode)}
                  opacity={activeLevel === undefined || activeLevel === bucket.level ? 1 : 0.4}
                  style={{ cursor: onSelectLevel ? 'pointer' : 'default' }}
                />
              ))}
            </Pie>
            <Tooltip
              contentStyle={tooltipStyle(mode)}
              formatter={(value: number, name: string) => {
                const bucket = data.find((b) => b.level === name);
                return [
                  `${formatInt(value)} (${formatPct(bucket?.pct ?? 0)}) · burn rate ${formatPct(
                    bucket?.burnedRatePct ?? 0,
                    2,
                  )}`,
                  name,
                ];
              }}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>

      {/* Legend doubles as the filter control, so identity is never colour-alone. */}
      <ul className="grid grid-cols-2 gap-1">
        {buckets.map((bucket) => (
          <li key={bucket.level}>
            <button
              type="button"
              onClick={() => onSelectLevel?.(bucket.level)}
              disabled={onSelectLevel === undefined}
              className="flex w-full items-center justify-between gap-2 rounded-sm px-1.5 py-1 text-left text-[11px] transition-colors hover:bg-panel-alt disabled:cursor-default"
              aria-pressed={activeLevel === bucket.level}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="led shrink-0"
                  style={{
                    backgroundColor: severityColor(bucket.level, mode),
                    color: severityColor(bucket.level, mode),
                  }}
                  aria-hidden
                />
                <span className="truncate">{bucket.level}</span>
              </span>
              <span className="numeral shrink-0" style={{ color: 'var(--ink-dim)' }}>
                {formatInt(bucket.count)} · {formatPct(bucket.pct, 0)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
        Total {formatInt(total)} · click a level to filter
      </p>
    </div>
  );
}

/* ============================================== burn rate by bucket (bars) */

/**
 * Burn rate per bucket, with n labelled and low-sample groups marked.
 *
 * A single measure on one axis: burn rate %. The counts live in the tooltip and
 * the axis label rather than on a second y-scale.
 */
export function BurnRateBars({
  buckets,
  mode,
  height = 220,
  fleetRate,
  horizontal = false,
  tickAngle = 0,
}: {
  buckets: readonly BucketStat[];
  mode: ThemeMode;
  height?: number;
  /** Draws the fleet average as a reference line, for honest comparison. */
  fleetRate?: number;
  horizontal?: boolean;
  /** Rotate x tick labels where category names are long enough to collide. */
  tickAngle?: number;
}): JSX.Element {
  const accent = accentColor(mode);
  const ink = axisInk(mode);
  const data = buckets.map((b) => ({ ...b, lowSampleMark: b.lowSample ? '*' : '' }));

  const tooltip = (
    <Tooltip
      cursor={{ fill: mode === 'light' ? '#0000000a' : '#ffffff0a' }}
      contentStyle={tooltipStyle(mode)}
      formatter={(value: number, _name: string, item: unknown) => {
        const row = (item as { payload?: BucketStat }).payload;
        return [
          `${formatPct(value, 2)} burned · n = ${formatInt(row?.count ?? 0)}` +
            (row?.lowSample === true ? ' (low sample)' : ''),
          'Burn rate',
        ];
      }}
    />
  );

  return (
    <div className="flex flex-col gap-1">
      <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          layout={horizontal ? 'vertical' : 'horizontal'}
          // Extra top room so the fleet reference label is never clipped.
          margin={{ top: 18, right: 12, bottom: tickAngle !== 0 ? 22 : 4, left: horizontal ? 8 : 0 }}
        >
          {horizontal ? (
            <>
              <XAxis type="number" {...axisProps(mode)} unit="%" />
              <YAxis type="category" dataKey="label" width={120} {...axisProps(mode)} />
            </>
          ) : (
            <>
              <XAxis
                dataKey="label"
                {...axisProps(mode)}
                interval={0}
                angle={tickAngle}
                textAnchor={tickAngle !== 0 ? 'end' : 'middle'}
                height={tickAngle !== 0 ? 48 : 30}
              />
              <YAxis {...axisProps(mode)} unit="%" width={38} />
            </>
          )}
          {tooltip}
          {fleetRate !== undefined && (
            // Unlabelled on purpose: an in-plot label clipped against the panel
            // edge at narrow widths. The value is stated in the caption below,
            // which cannot clip.
            <ReferenceLine
              {...(horizontal ? { x: fleetRate } : { y: fleetRate })}
              stroke={ink.axis}
              strokeDasharray="3 3"
            />
          )}
          <Bar
            dataKey="burnedRatePct"
            radius={horizontal ? BAR_RADIUS_HORIZONTAL : BAR_RADIUS}
            maxBarSize={horizontal ? 18 : 42}
            isAnimationActive={false}
          >
            {data.map((row) => (
              <Cell
                key={row.label}
                fill={accent}
                // Low-sample groups are visibly de-emphasised as well as labelled.
                opacity={row.lowSample ? 0.4 : 1}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      </div>
      {fleetRate !== undefined && (
        <p className="numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
          <span aria-hidden>- - -</span> fleet average {formatPct(fleetRate, 2)}
        </p>
      )}
    </div>
  );
}

/* ================================================= counts by bucket (bars) */

/** Plain count distribution, e.g. burning-rate steps with n per value. */
export function CountBars({
  buckets,
  mode,
  height = 200,
}: {
  buckets: readonly BucketStat[];
  mode: ThemeMode;
  height?: number;
}): JSX.Element {
  const accent = accentColor(mode);
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={[...buckets]} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
          <XAxis dataKey="label" {...axisProps(mode)} interval={0} />
          <YAxis {...axisProps(mode)} width={46} />
          <Tooltip
            cursor={{ fill: mode === 'light' ? '#0000000a' : '#ffffff0a' }}
            contentStyle={tooltipStyle(mode)}
            formatter={(value: number, _n: string, item: unknown) => {
              const row = (item as { payload?: BucketStat }).payload;
              return [
                `${formatInt(value)} transformers · burn rate ${formatPct(
                  row?.burnedRatePct ?? 0,
                  2,
                )}`,
                'Count',
              ];
            }}
          />
          <Bar dataKey="count" radius={BAR_RADIUS} maxBarSize={42} isAnimationActive={false}>
            {buckets.map((row) => (
              <Cell key={row.label} fill={accent} opacity={row.lowSample ? 0.4 : 1} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ============================================ burned vs not burned (donut) */

export function OutcomeDonut({
  burned,
  notBurned,
  mode,
}: {
  burned: number;
  notBurned: number;
  mode: ThemeMode;
}): JSX.Element {
  const colors = outcomeColors(mode);
  const total = burned + notBurned;
  const data = [
    { name: 'Burned 2020', value: burned, color: colors.burned },
    { name: 'Not burned', value: notBurned, color: colors.notBurned },
  ];

  return (
    <div className="flex flex-col gap-2">
      <div style={{ height: 170 }}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="value"
              nameKey="name"
              innerRadius="56%"
              outerRadius="82%"
              paddingAngle={2}
              strokeWidth={0}
              isAnimationActive={false}
            >
              {data.map((d) => (
                <Cell key={d.name} fill={d.color} />
              ))}
            </Pie>
            <Tooltip
              contentStyle={tooltipStyle(mode)}
              formatter={(value: number, name: string) => [
                `${formatInt(value)} (${formatPct(total === 0 ? 0 : (value / total) * 100, 2)})`,
                name,
              ]}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="space-y-1">
        {data.map((d) => (
          <li key={d.name} className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1.5">
              <span
                className="led"
                style={{ backgroundColor: d.color, color: d.color }}
                aria-hidden
              />
              {d.name}
            </span>
            <span className="numeral" style={{ color: 'var(--ink-dim)' }}>
              {formatInt(d.value)} · {formatPct(total === 0 ? 0 : (d.value / total) * 100, 2)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ====================================== segment bars (the "platform" chart) */

/**
 * Horizontal segment breakdown - the equivalent of the reference dashboard's
 * platform-wise engagement bars. Shows share of fleet per category with the
 * count and burn rate direct-labelled.
 */
export function SegmentBars({
  segments,
  total,
  mode,
  stableKeys,
  metric = 'count',
  limit = 6,
}: {
  segments: readonly SegmentStat[];
  total: number;
  mode: ThemeMode;
  stableKeys: readonly string[];
  metric?: 'count' | 'burnedRatePct' | 'avgRiskScore';
  limit?: number;
}): JSX.Element {
  const shown = segments.slice(0, limit);
  const maxValue = Math.max(...shown.map((s) => s[metric]), 1);

  const unitOf = (value: number): string =>
    metric === 'count'
      ? formatInt(value)
      : metric === 'burnedRatePct'
        ? formatPct(value, 2)
        : formatNumber(value, 1);

  return (
    <ul className="space-y-2.5">
      {shown.map((segment) => {
        const color = categoricalColor(segment.key, stableKeys, mode);
        const widthPct = (segment[metric] / maxValue) * 100;
        return (
          <li key={segment.key}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-[11px]">
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="led shrink-0"
                  style={{ backgroundColor: color, color }}
                  aria-hidden
                />
                <span className="truncate" title={segment.label}>
                  {segment.label}
                </span>
                {segment.lowSample && (
                  <span className="numeral shrink-0 text-[9px]" style={{ color: 'var(--accent-warm)' }}>
                    low n
                  </span>
                )}
              </span>
              <span className="numeral shrink-0" style={{ color: 'var(--ink-dim)' }}>
                {unitOf(segment[metric])}
                {metric === 'count' && (
                  <span style={{ color: 'var(--ink-faint)' }}>
                    {' '}
                    ({formatPct(total === 0 ? 0 : (segment.count / total) * 100, 1)})
                  </span>
                )}
              </span>
            </div>
            <div
              className="h-2 w-full overflow-hidden rounded-sm"
              style={{ backgroundColor: 'var(--panel-alt)' }}
              role="img"
              aria-label={`${segment.label}: ${unitOf(segment[metric])}, n = ${formatInt(segment.count)}`}
            >
              <div
                className="h-full rounded-sm transition-all"
                style={{ width: `${widthPct}%`, backgroundColor: color }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* ======================================== risk score histogram (area chart) */

/**
 * Distribution of the risk score across the selection, drawn as an area.
 *
 * This replaces the reference dashboard's time-series "velocity trend". The x
 * axis is SCORE, not time - the dataset has no timestamps, so no trend line of
 * any kind can honestly be drawn.
 */
export function ScoreHistogramArea({
  bins,
  mode,
  meanScore,
  height = 200,
}: {
  bins: readonly HistogramBin[];
  mode: ThemeMode;
  meanScore?: number;
  height?: number;
}): JSX.Element {
  const accent = accentColor(mode);
  const ink = axisInk(mode);

  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        {/* top margin leaves room for the mean reference label, which was
            otherwise clipped by the top edge of the SVG */}
        <AreaChart data={[...bins]} margin={{ top: 20, right: 12, bottom: 4, left: 0 }}>
          <defs>
            <linearGradient id="scoreFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={accent} stopOpacity={0.45} />
              <stop offset="100%" stopColor={accent} stopOpacity={0.04} />
            </linearGradient>
          </defs>
          <XAxis dataKey="label" {...axisProps(mode)} interval={3} />
          <YAxis {...axisProps(mode)} width={46} />
          <Tooltip
            cursor={{ stroke: ink.axis, strokeWidth: 1 }}
            contentStyle={tooltipStyle(mode)}
            formatter={(value: number, _n: string, item: unknown) => {
              const row = (item as { payload?: HistogramBin }).payload;
              return [
                `${formatInt(value)} transformers (${formatPct(row?.pct ?? 0, 1)})`,
                `Score ${row?.label ?? ''}`,
              ];
            }}
          />
          {meanScore !== undefined && (
            <ReferenceLine
              x={bins.find((b) => meanScore >= b.binStart && meanScore < b.binEnd)?.label}
              stroke={ink.axis}
              strokeDasharray="3 3"
              label={{
                value: `mean ${meanScore.toFixed(1)}`,
                position: 'top',
                fill: ink.label,
                fontSize: 9,
                fontFamily: 'IBM Plex Mono, monospace',
              }}
            />
          )}
          <Area
            type="monotone"
            dataKey="count"
            stroke={accent}
            strokeWidth={2}
            fill="url(#scoreFill)"
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ================================================= likelihood vs impact */

/**
 * The risk matrix: predicted likelihood against measured consequence.
 *
 * The axes come from different places on purpose. Likelihood is the trained
 * model's probability; impact is a weighted index of EENS, users and power,
 * i.e. an observable property of what sits downstream rather than a
 * prediction. They are shown apart rather than multiplied into one number -
 * multiplying them is exactly what made the old Analytical Risk Score rank
 * burned transformers below survivors.
 *
 * Capped at 2,000 points with every burned transformer kept, and the caption
 * says exactly how many of how many are drawn.
 */
export function LikelihoodImpactScatter({
  scatter,
  mode,
  height = 240,
}: {
  scatter: SampledScatter;
  mode: ThemeMode;
  height?: number;
}): JSX.Element {
  const colors = outcomeColors(mode);
  const ink = axisInk(mode);

  const burned = scatter.points.filter((p) => p.burned === 1);
  const notBurned = scatter.points.filter((p) => p.burned !== 1);

  return (
    <div className="flex flex-col gap-2">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 8, right: 12, bottom: 16, left: 0 }}>
            <XAxis
              type="number"
              dataKey="x"
              name="Likelihood (model probability)"
              domain={[0, 1]}
              {...axisProps(mode)}
              label={{
                value: 'Likelihood - model predicted probability',
                position: 'insideBottom',
                offset: -8,
                fill: ink.label,
                fontSize: 10,
                fontFamily: 'IBM Plex Mono, monospace',
              }}
            />
            <YAxis
              type="number"
              dataKey="y"
              name="Impact (consequence)"
              domain={[0, 1]}
              width={56}
              label={{
                value: 'Impact - consequence',
                angle: -90,
                position: 'insideLeft',
                style: { textAnchor: 'middle' },
                fill: ink.label,
                fontSize: 10,
                fontFamily: 'IBM Plex Mono, monospace',
              }}
              {...axisProps(mode)}
            />
            <ZAxis range={[18, 18]} />
            <Tooltip
              cursor={{ strokeDasharray: '3 3', stroke: ink.axis }}
              contentStyle={tooltipStyle(mode)}
              formatter={(value: number, name: string) => [value.toFixed(3), name]}
              labelFormatter={() => ''}
            />
            {/* Quadrant dividers at the midpoint of each sub-score. */}
            <ReferenceLine x={0.5} stroke={ink.grid} strokeDasharray="2 4" />
            <ReferenceLine y={0.5} stroke={ink.grid} strokeDasharray="2 4" />
            <Scatter
              name="Not burned"
              data={notBurned}
              fill={colors.notBurned}
              fillOpacity={0.35}
              isAnimationActive={false}
            />
            <Scatter
              name="Burned 2020"
              data={burned}
              fill={colors.burned}
              fillOpacity={0.9}
              isAnimationActive={false}
            />
            <Legend
              verticalAlign="top"
              height={22}
              wrapperStyle={{ fontSize: 10, fontFamily: 'IBM Plex Mono, monospace' }}
            />
          </ScatterChart>
        </ResponsiveContainer>
      </div>
      <p className="numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
        Showing {formatInt(scatter.shown)} of {formatInt(scatter.total)} points
        {scatter.capped && ' (deterministic stratified sample, seed 42; all burned points kept)'}
        {scatter.pearsonR !== null && ` · r = ${scatter.pearsonR.toFixed(3)} on the full set`}
      </p>
    </div>
  );
}

/** Shared caption for any chart whose groups can fall below the sample floor. */
export function LowSampleCaption(): JSX.Element {
  return (
    <p className="text-[10px]" style={{ color: 'var(--ink-faint)' }}>
      Faded bars mark groups with n &lt; {LOW_SAMPLE_THRESHOLD} - too small to read anything into.
    </p>
  );
}
