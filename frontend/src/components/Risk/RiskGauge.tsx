/**
 * components/Risk/RiskGauge.tsx
 *
 * Transformer Risk Index gauge - a custom SVG semi-circle, because Recharts has
 * no gauge primitive.
 *
 * Shows the mean risk score of the CURRENT filtered selection, with the four
 * level bands drawn to the configured thresholds and a P90 marker so the tail is
 * visible next to the average. Every number is passed in computed; nothing here
 * invents a value.
 */

import { AnalyticalIndexNote } from '@/components/common';
import { RISK_CONFIG, RISK_LEVELS, riskLevelFromScore, riskLevelRange } from '@/utils/riskConfig';
import { riskLevelColor } from '@/utils/formatters';

const RADIUS = 110;
const CENTER_X = 140;
const CENTER_Y = 130;
const TRACK_WIDTH = 16;

/** Score 0-100 -> angle in degrees across a 180-degree sweep (180 = left). */
function scoreToAngle(score: number): number {
  const clamped = Math.min(100, Math.max(0, score));
  return 180 - (clamped / 100) * 180;
}

function polar(angleDeg: number, radius: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: CENTER_X + radius * Math.cos(rad), y: CENTER_Y - radius * Math.sin(rad) };
}

/** SVG arc path between two scores at a given radius. */
function arcPath(fromScore: number, toScore: number, radius: number): string {
  const start = polar(scoreToAngle(fromScore), radius);
  const end = polar(scoreToAngle(toScore), radius);
  const largeArc = Math.abs(toScore - fromScore) > 50 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y}`;
}

export function RiskGauge({
  meanScore,
  p90Score,
  sampleSize,
}: {
  meanScore: number;
  p90Score: number;
  sampleSize: number;
}): JSX.Element {
  const level = riskLevelFromScore(meanScore);
  const needleAngle = scoreToAngle(meanScore);
  const needleEnd = polar(needleAngle, RADIUS - TRACK_WIDTH - 10);
  const p90 = polar(scoreToAngle(p90Score), RADIUS);
  const p90Inner = polar(scoreToAngle(p90Score), RADIUS - TRACK_WIDTH);

  const bands = RISK_LEVELS.map((lvl) => {
    const range = riskLevelRange(lvl);
    return {
      level: lvl,
      // Bands are drawn edge-to-edge: LOW covers 0-30, MEDIUM 30-60, and so on,
      // so the arc has no gaps even though the LEVELS use integer boundaries.
      from: lvl === 'LOW' ? 0 : range.min - 1,
      to: range.max,
      color: riskLevelColor(lvl),
    };
  });

  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 280 170"
        className="w-full max-w-[300px]"
        role="img"
        aria-label={
          `Transformer risk index. Mean risk score ${meanScore.toFixed(1)} out of 100, ` +
          `level ${level}. 90th percentile ${p90Score.toFixed(1)}. ` +
          `Based on ${sampleSize.toLocaleString('en-US')} transformers.`
        }
      >
        {bands.map((band) => (
          <path
            key={band.level}
            d={arcPath(band.from, band.to, RADIUS - TRACK_WIDTH / 2)}
            fill="none"
            stroke={band.color}
            strokeWidth={TRACK_WIDTH}
            // 2px surface gap between adjacent fills.
            strokeLinecap="butt"
            opacity={band.level === level ? 1 : 0.35}
          />
        ))}

        {/* Band boundary ticks, labelled with the actual thresholds. */}
        {[0, RISK_CONFIG.thresholds.low, RISK_CONFIG.thresholds.medium, RISK_CONFIG.thresholds.high, 100].map(
          (tick) => {
            const outer = polar(scoreToAngle(tick), RADIUS + 2);
            const label = polar(scoreToAngle(tick), RADIUS + 14);
            return (
              <g key={tick}>
                <circle cx={outer.x} cy={outer.y} r={1.5} fill="var(--ink-faint)" />
                <text
                  x={label.x}
                  y={label.y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize="9"
                  fontFamily="IBM Plex Mono, monospace"
                  fill="var(--ink-faint)"
                >
                  {tick}
                </text>
              </g>
            );
          },
        )}

        {/* P90 marker - the tail, next to the average. */}
        <line
          x1={p90.x}
          y1={p90.y}
          x2={p90Inner.x}
          y2={p90Inner.y}
          stroke="var(--ink)"
          strokeWidth={2}
        />

        {/* Needle = mean of the filtered selection. */}
        <line
          x1={CENTER_X}
          y1={CENTER_Y}
          x2={needleEnd.x}
          y2={needleEnd.y}
          stroke="var(--ink)"
          strokeWidth={2.5}
          strokeLinecap="round"
        />
        <circle cx={CENTER_X} cy={CENTER_Y} r={5} fill="var(--ink)" />
        <circle cx={CENTER_X} cy={CENTER_Y} r={2} fill="var(--panel)" />

        <text
          x={CENTER_X}
          y={CENTER_Y - 42}
          textAnchor="middle"
          fontSize="30"
          fontWeight="600"
          fontFamily="IBM Plex Mono, monospace"
          fill={riskLevelColor(level)}
        >
          {meanScore.toFixed(1)}
        </text>
        <text
          x={CENTER_X}
          y={CENTER_Y - 24}
          textAnchor="middle"
          fontSize="9"
          fontFamily="IBM Plex Mono, monospace"
          fill="var(--ink-faint)"
          letterSpacing="1.5"
        >
          MEAN SCORE / 100
        </text>
      </svg>

      <p className="numeral mt-1 text-xs">
        Risk Score: {meanScore.toFixed(1)}/100 ·{' '}
        <span style={{ color: riskLevelColor(level) }}>{level}</span>
      </p>
      <p className="numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
        P90 {p90Score.toFixed(1)} · n = {sampleSize.toLocaleString('en-US')}
      </p>

      <div className="mt-2 border-t pt-2" style={{ borderColor: 'var(--edge)' }}>
        <AnalyticalIndexNote />
      </div>
    </div>
  );
}
