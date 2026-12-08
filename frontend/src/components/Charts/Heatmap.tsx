/**
 * components/Charts/Heatmap.tsx
 *
 * Client Type x Installation Type heatmap, built as a CSS grid because Recharts
 * has no heatmap primitive.
 *
 * Colour is SEQUENTIAL - one hue, light to dark - which is the correct encoding
 * for a magnitude. Cells below the sample floor are greyed out and excluded from
 * the colour scale entirely, so a single-transformer cell cannot look like the
 * hottest square on the grid.
 */

import type { CrossTabCell } from '@/types/transformer';
import { HEATMAP_LOW_SAMPLE_THRESHOLD } from '@/utils/riskConfig';
import { formatInt, formatNumber, formatPct } from '@/utils/formatters';
import type { ThemeMode } from '@/utils/chartTheme';

export type HeatmapMetric = 'avgRiskScore' | 'burnedRatePct' | 'count';

const METRIC_LABELS: Record<HeatmapMetric, string> = {
  avgRiskScore: 'Average risk score',
  burnedRatePct: 'Burn rate %',
  count: 'Transformer count',
};

function formatMetric(metric: HeatmapMetric, value: number): string {
  if (metric === 'count') return formatInt(value);
  if (metric === 'burnedRatePct') return formatPct(value, 1);
  return formatNumber(value, 1);
}

/** Single-hue sequential ramp. Intensity encodes magnitude, nothing else. */
function cellColor(ratio: number, mode: ThemeMode): string {
  const clamped = Math.min(1, Math.max(0, ratio));
  // Dark theme: deepen toward cyan. Light theme: deepen toward teal.
  return mode === 'light'
    ? `color-mix(in srgb, #0e7490 ${(clamped * 85).toFixed(0)}%, #ffffff)`
    : `color-mix(in srgb, #22d3ee ${(clamped * 72).toFixed(0)}%, #0e1626)`;
}

export function Heatmap({
  cells,
  rowKeys,
  colKeys,
  metric,
  mode,
}: {
  cells: readonly CrossTabCell[];
  rowKeys: readonly string[];
  colKeys: readonly string[];
  metric: HeatmapMetric;
  mode: ThemeMode;
}): JSX.Element {
  const byKey = new Map(cells.map((c) => [`${c.rowKey}||${c.colKey}`, c]));

  // The scale is built ONLY from cells above the sample floor, so noise from a
  // 1-row cell cannot stretch the ramp and wash out everything else.
  const scaleValues = cells
    .filter((c) => !c.lowSample && c.count > 0)
    .map((c) => c[metric]);
  const maxValue = scaleValues.length > 0 ? Math.max(...scaleValues) : 1;
  const minValue = scaleValues.length > 0 ? Math.min(...scaleValues) : 0;
  const span = maxValue - minValue;

  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <table className="w-full border-separate text-[10px]" style={{ borderSpacing: 2 }}>
          <caption className="sr-only">
            {METRIC_LABELS[metric]} by client type and installation type
          </caption>
          <thead>
            <tr>
              <th scope="col" className="micro-label sticky left-0 text-left font-normal">
                Client \ Installation
              </th>
              {colKeys.map((col) => (
                <th
                  key={col}
                  scope="col"
                  className="micro-label max-w-[72px] truncate px-1 text-left font-normal"
                  title={col}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowKeys.map((row) => (
              <tr key={row}>
                <th
                  scope="row"
                  className="max-w-[110px] truncate pr-2 text-left font-normal"
                  style={{ color: 'var(--ink-dim)' }}
                  title={row}
                >
                  {row}
                </th>
                {colKeys.map((col) => {
                  const cell = byKey.get(`${row}||${col}`);
                  const empty = cell === undefined || cell.count === 0;
                  const low = !empty && cell.lowSample;
                  const ratio =
                    empty || low || span === 0 ? 0 : (cell[metric] - minValue) / span;

                  return (
                    <td
                      key={col}
                      className="h-8 min-w-[52px] rounded-sm px-1 text-center"
                      style={{
                        backgroundColor: empty
                          ? 'transparent'
                          : low
                            ? 'var(--panel-alt)'
                            : cellColor(ratio, mode),
                        color: low || ratio < 0.55 ? 'var(--ink-dim)' : 'var(--bg)',
                        border: `1px solid ${empty ? 'var(--edge)' : 'transparent'}`,
                      }}
                      title={
                        empty
                          ? `${row} x ${col}: no transformers`
                          : `${row} x ${col}\n` +
                            `n = ${formatInt(cell.count)}${low ? ' (low sample - greyed)' : ''}\n` +
                            `avg risk ${formatNumber(cell.avgRiskScore, 1)}\n` +
                            `burn rate ${formatPct(cell.burnedRatePct, 2)}`
                      }
                    >
                      <span className="numeral">
                        {empty ? '-' : formatMetric(metric, cell[metric])}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[10px]" style={{ color: 'var(--ink-faint)' }}>
        <span className="flex items-center gap-1">
          <span className="inline-block h-3 w-16 rounded-sm"
            style={{
              background: `linear-gradient(to right, ${cellColor(0, mode)}, ${cellColor(1, mode)})`,
            }}
            aria-hidden
          />
          {METRIC_LABELS[metric]}: {formatMetric(metric, minValue)} - {formatMetric(metric, maxValue)}
        </span>
        <span className="flex items-center gap-1">
          <span
            className="inline-block h-3 w-3 rounded-sm"
            style={{ backgroundColor: 'var(--panel-alt)' }}
            aria-hidden
          />
          n &lt; {HEATMAP_LOW_SAMPLE_THRESHOLD} (excluded from the colour scale)
        </span>
      </div>
    </div>
  );
}
