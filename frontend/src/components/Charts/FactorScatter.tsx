/**
 * components/Charts/FactorScatter.tsx
 *
 * One factor plotted against the model risk score, with a least-squares
 * trend line and the Pearson r computed on the FULL set (not the drawn sample).
 *
 * Honesty notes baked into the component:
 *  - the caption always states how many of how many points are drawn
 *  - discrete factors are jittered, and the jitter amount is disclosed
 *  - r is labelled "partly by construction" when the factor is a score input,
 *    because a factor that feeds the score will correlate with it by definition
 */

import {
  CartesianGrid,
  Line,
  ComposedChart,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';

import type { SampledScatter } from '@/types/transformer';
import { axisInk, outcomeColors, tooltipStyle, type ThemeMode } from '@/utils/chartTheme';
import { formatInt, formatNumber } from '@/utils/formatters';

/**
 * Axis ticks must be readable. Jitter and log scales otherwise produce labels
 * like "0.023082885746844115", and Recharts will happily render all 17 digits.
 */
/**
 * Decade-ish ticks for a log axis: 1, 2, 5 per power of ten, clipped to the
 * data range. Gives six or seven readable labels instead of one per value.
 */
function decadeTicks(values: readonly number[]): number[] {
  const positive = values.filter((v) => Number.isFinite(v) && v > 0);
  if (positive.length === 0) return [];
  const min = Math.min(...positive);
  const max = Math.max(...positive);

  const ticks: number[] = [];
  for (let exp = Math.floor(Math.log10(min)); exp <= Math.ceil(Math.log10(max)); exp += 1) {
    for (const mantissa of [1, 2, 5]) {
      const tick = mantissa * 10 ** exp;
      if (tick >= min && tick <= max) ticks.push(tick);
    }
  }
  return ticks.length >= 2 ? ticks : [min, max];
}

function tickLabel(value: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs >= 1000) return `${Math.round(value / 1000)}k`;
  if (abs >= 10) return String(Math.round(value));
  if (abs >= 1) return value.toFixed(1);
  if (abs === 0) return '0';
  return value.toFixed(2);
}

export function FactorScatter({
  scatter,
  mode,
  xLabel,
  logX = false,
  isScoreInput,
  height = 230,
}: {
  scatter: SampledScatter;
  mode: ThemeMode;
  xLabel: string;
  /** Heavily skewed factors (power, EENS, users) read better on a log axis. */
  logX?: boolean;
  isScoreInput: boolean;
  height?: number;
}): JSX.Element {
  const ink = axisInk(mode);
  const colors = outcomeColors(mode);

  const points = scatter.points.map((p) => ({
    x: p.xJitter,
    y: p.y,
    burned: p.burned,
    id: p.id,
    rawX: p.x,
  }));

  const burned = points.filter((p) => p.burned === 1);
  const notBurned = points.filter((p) => p.burned !== 1);
  const xs = points.map((p) => p.x).filter((v) => Number.isFinite(v));

  // Trend line drawn across the observed x range using the fitted slope.
  const minX = xs.length > 0 ? Math.min(...xs) : 0;
  const maxX = xs.length > 0 ? Math.max(...xs) : 1;
  const trendData =
    scatter.trend === null
      ? []
      : [minX, maxX].map((x) => ({
          x,
          trend: scatter.trend!.intercept + scatter.trend!.slope * x,
        }));

  return (
    <div className="flex flex-col gap-1.5">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart margin={{ top: 8, right: 14, bottom: 18, left: 0 }}>
            <CartesianGrid stroke={ink.grid} strokeDasharray="2 4" vertical={false} />
            <XAxis
              type="number"
              dataKey="x"
              name={xLabel}
              scale={logX ? 'log' : 'linear'}
              domain={logX ? ['auto', 'auto'] : ['auto', 'auto']}
              allowDataOverflow={false}
              tick={{ fontSize: 10, fontFamily: 'IBM Plex Mono, monospace', fill: ink.label }}
              tickFormatter={tickLabel}
              // A log axis ignores tickCount and emits one tick per distinct
              // value, which ran "5 10 15 20 25 30 38 45 50 75 100 125..."
              // into an unreadable smear. Explicit decade ticks fix it.
              {...(logX
                ? { ticks: decadeTicks(xs) }
                : { tickCount: 5, minTickGap: 24 })}
              axisLine={{ stroke: ink.axis }}
              tickLine={false}
              label={{
                value: logX ? `${xLabel} (log scale)` : xLabel,
                position: 'insideBottom',
                offset: -10,
                fill: ink.label,
                fontSize: 10,
                fontFamily: 'IBM Plex Mono, monospace',
              }}
            />
            <YAxis
              type="number"
              dataKey="y"
              name="Risk score"
              domain={[0, 100]}
              width={40}
              tick={{ fontSize: 10, fontFamily: 'IBM Plex Mono, monospace', fill: ink.label }}
              axisLine={{ stroke: ink.axis }}
              tickLine={false}
            />
            <ZAxis range={[14, 14]} />
            <Tooltip
              cursor={{ strokeDasharray: '3 3', stroke: ink.axis }}
              contentStyle={tooltipStyle(mode)}
              formatter={(value: number, name: string) => [formatNumber(value, 2), name]}
              labelFormatter={() => ''}
            />
            <Scatter
              name="Not burned"
              data={notBurned}
              fill={colors.notBurned}
              fillOpacity={0.3}
              isAnimationActive={false}
            />
            <Scatter
              name="Burned 2020"
              data={burned}
              fill={colors.burned}
              fillOpacity={0.85}
              isAnimationActive={false}
            />
            {trendData.length === 2 && (
              <Line
                data={trendData}
                dataKey="trend"
                stroke={ink.label}
                strokeWidth={2}
                strokeDasharray="5 4"
                dot={false}
                isAnimationActive={false}
                legendType="none"
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <p className="numeral text-[10px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
        Showing {formatInt(scatter.shown)} of {formatInt(scatter.total)} points
        {scatter.capped && ' (stratified sample, seed 42; all burned points kept)'}
        {scatter.pearsonR !== null && ` · r = ${scatter.pearsonR.toFixed(3)}`}
        {isScoreInput && scatter.pearsonR !== null && ' · partly by construction'}
      </p>
    </div>
  );
}
