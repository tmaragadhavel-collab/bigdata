/**
 * components/Dashboard/StatCard.tsx
 *
 * A KPI tile: micro-label, hero number, one-line explanation, and a comparison
 * chip.
 *
 * The reference dashboard puts "+12.4%" trend arrows on these. We cannot: the
 * dataset is a single 2020 snapshot with no time axis, so a trend would be
 * fabricated. The chip instead carries a real comparison - "vs fleet average"
 * or "% of fleet" - computed from the unfiltered baseline.
 */

import type { ReactNode } from 'react';
import { Minus, TrendingDown, TrendingUp } from 'lucide-react';

import { formatPct } from '@/utils/formatters';

export type ComparisonKind = 'vs-fleet' | 'share' | 'none';

export interface StatCardProps {
  readonly label: string;
  readonly value: string;
  readonly unit?: string;
  readonly explanation: string;
  readonly icon: ReactNode;
  /** Current value and the unfiltered fleet baseline, for "vs fleet average". */
  readonly comparison?:
    | { kind: 'vs-fleet'; current: number; baseline: number; invertGood?: boolean }
    | { kind: 'share'; part: number; whole: number; label?: string }
    | { kind: 'none' };
  readonly accent?: string;
}

function VsFleetChip({
  current,
  baseline,
}: {
  current: number;
  baseline: number;
}): JSX.Element {
  // A filtered view equal to the fleet is the common case; say so plainly
  // rather than rendering a misleading 0.0%.
  if (baseline === 0 || Math.abs(current - baseline) < 1e-9) {
    return (
      <span className="flex items-center gap-1" style={{ color: 'var(--ink-faint)' }}>
        <Minus size={11} aria-hidden />
        same as fleet
      </span>
    );
  }
  const deltaPct = ((current - baseline) / Math.abs(baseline)) * 100;
  const higher = deltaPct > 0;
  return (
    <span className="flex items-center gap-1" style={{ color: 'var(--ink-dim)' }}>
      {higher ? <TrendingUp size={11} aria-hidden /> : <TrendingDown size={11} aria-hidden />}
      <span className="numeral">
        {higher ? '+' : ''}
        {deltaPct.toFixed(1)}%
      </span>
      vs fleet avg
    </span>
  );
}

export function StatCard({
  label,
  value,
  unit,
  explanation,
  icon,
  comparison = { kind: 'none' },
  accent = 'var(--accent)',
}: StatCardProps): JSX.Element {
  return (
    <article className="panel flex flex-col gap-2 p-3.5">
      <header className="flex items-start justify-between gap-2">
        <h3 className="micro-label leading-tight">{label}</h3>
        <span className="shrink-0" style={{ color: accent }} aria-hidden>
          {icon}
        </span>
      </header>

      <p className="numeral text-2xl font-semibold leading-none" style={{ color: accent }}>
        {value}
        {unit !== undefined && (
          <span className="ml-1 text-xs font-normal" style={{ color: 'var(--ink-faint)' }}>
            {unit}
          </span>
        )}
      </p>

      <p className="text-[11px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
        {explanation}
      </p>

      <footer className="mt-auto pt-1 text-[10px]">
        {comparison.kind === 'vs-fleet' && (
          <VsFleetChip current={comparison.current} baseline={comparison.baseline} />
        )}
        {comparison.kind === 'share' && (
          <span className="numeral" style={{ color: 'var(--ink-dim)' }}>
            {formatPct(comparison.whole === 0 ? 0 : (comparison.part / comparison.whole) * 100)}{' '}
            <span className="font-sans">{comparison.label ?? 'of fleet'}</span>
          </span>
        )}
      </footer>
    </article>
  );
}
