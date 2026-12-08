/**
 * components/Simulated/SimulatedSensorPanel.tsx
 *
 * THE ONLY SYNTHETIC DATA IN THIS APPLICATION.
 *
 * Dataset_Year_2020.csv has no timestamps and no sensor fields. This panel
 * exists solely to illustrate the sensor pipeline planned for the Hadoop
 * deployment, and it is fenced off accordingly:
 *
 *   - it lives in its own components/Simulated/ directory
 *   - the payload carries isSimulated: true
 *   - a SIMULATED badge and the full disclaimer are rendered above the charts,
 *     not tucked into a footnote
 *   - the series is derived deterministically from the transformer ID and its
 *     risk score, so it is reproducible and obviously not measured
 *
 * Nothing on any other page reads this data.
 */

import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FlaskConical } from 'lucide-react';

import { useSimulatedSeries } from '@/hooks/queries';
import { ChartSkeleton, QueryState } from '@/components/common';
import { accentColor, axisInk, severityColor, tooltipStyle, type ThemeMode } from '@/utils/chartTheme';

export function SimulatedSensorPanel({
  transformerId,
  mode,
}: {
  transformerId: string;
  mode: ThemeMode;
}): JSX.Element {
  const series = useSimulatedSeries(transformerId);
  const ink = axisInk(mode);
  const accent = accentColor(mode);

  const axis = {
    tick: { fontSize: 10, fontFamily: 'IBM Plex Mono, monospace', fill: ink.label },
    axisLine: { stroke: ink.axis },
    tickLine: false,
  };

  return (
    <section
      className="rounded-sm border p-4"
      style={{ borderColor: 'var(--accent-warm)', backgroundColor: 'var(--panel)' }}
    >
      <header className="mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <FlaskConical size={15} style={{ color: 'var(--accent-warm)' }} aria-hidden />
          <h2 className="text-sm font-semibold">Simulated Sensor Telemetry</h2>
          <span
            className="numeral rounded-sm border px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.18em]"
            style={{ borderColor: 'var(--accent-warm)', color: 'var(--accent-warm)' }}
          >
            Simulated
          </span>
        </div>
        <QueryState query={series} skeleton={<></>}>
          {(data) => (
            <p
              className="mt-2 text-[11px] leading-snug"
              style={{ color: 'var(--accent-warm)' }}
            >
              {data.disclaimer}
            </p>
          )}
        </QueryState>
      </header>

      <QueryState query={series} skeleton={<ChartSkeleton height={200} />}>
        {(data) => (
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <p className="micro-label mb-1">Illustrative Health Index (12 months)</p>
              <div style={{ height: 190 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={[...data.points]} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                    <defs>
                      <linearGradient id="simHealth" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={severityColor('MEDIUM', mode)} stopOpacity={0.4} />
                        <stop offset="100%" stopColor={severityColor('MEDIUM', mode)} stopOpacity={0.03} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke={ink.grid} strokeDasharray="2 4" vertical={false} />
                    <XAxis dataKey="label" {...axis} />
                    <YAxis domain={[0, 100]} width={34} {...axis} />
                    <Tooltip
                      contentStyle={tooltipStyle(mode)}
                      formatter={(value: number) => [value.toFixed(1), 'Health index (simulated)']}
                    />
                    <Area
                      type="monotone"
                      dataKey="healthIndex"
                      stroke={severityColor('MEDIUM', mode)}
                      strokeWidth={2}
                      fill="url(#simHealth)"
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div>
              <p className="micro-label mb-1">Illustrative Sensor Readings</p>
              <div style={{ height: 190 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={[...data.points]} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                    <CartesianGrid stroke={ink.grid} strokeDasharray="2 4" vertical={false} />
                    <XAxis dataKey="label" {...axis} />
                    {/* One axis only: load % and oil temperature share a 0-100
                        range, so no second scale is introduced. */}
                    <YAxis width={34} {...axis} />
                    <Tooltip contentStyle={tooltipStyle(mode)} />
                    <Line
                      type="monotone"
                      dataKey="oilTemperatureC"
                      name="Oil temp (C)"
                      stroke={accent}
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="loadPct"
                      name="Load (%)"
                      stroke={severityColor('HIGH', mode)}
                      strokeWidth={2}
                      strokeDasharray="4 3"
                      dot={false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <ul className="mt-1 flex flex-wrap gap-3 text-[10px]" style={{ color: 'var(--ink-faint)' }}>
                <li className="flex items-center gap-1">
                  <span className="led" style={{ backgroundColor: accent, color: accent }} aria-hidden />
                  Oil temperature (C)
                </li>
                <li className="flex items-center gap-1">
                  <span
                    className="led"
                    style={{
                      backgroundColor: severityColor('HIGH', mode),
                      color: severityColor('HIGH', mode),
                    }}
                    aria-hidden
                  />
                  Load (%)
                </li>
              </ul>
            </div>

            <div className="lg:col-span-2">
              <p className="micro-label mb-1.5">Latest simulated values</p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {(() => {
                  const last = data.points[data.points.length - 1];
                  if (last === undefined) return null;
                  return [
                    ['Oil temperature', `${last.oilTemperatureC} C`],
                    ['Load', `${last.loadPct} %`],
                    ['Dissolved gas', `${last.dissolvedGasPpm} ppm`],
                    ['Vibration', `${last.vibrationMm} mm/s`],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <p className="micro-label">{label}</p>
                      <p className="numeral text-sm" style={{ color: 'var(--accent-warm)' }}>
                        {value}
                      </p>
                    </div>
                  ));
                })()}
              </div>
            </div>
          </div>
        )}
      </QueryState>
    </section>
  );
}
