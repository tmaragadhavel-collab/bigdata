/**
 * utils/formatters.ts
 *
 * Display formatting only. Every value passed in is already computed - nothing
 * here rounds a number into looking better than it is.
 */

import type { RiskLevel } from '@/types/transformer';

const NUMBER = new Intl.NumberFormat('en-US');
const ONE_DP = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const TWO_DP = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatInt(value: number): string {
  return NUMBER.format(Math.round(value));
}

export function formatNumber(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '-';
  if (digits === 0) return formatInt(value);
  if (digits === 1) return ONE_DP.format(value);
  if (digits === 2) return TWO_DP.format(value);
  return value.toFixed(digits);
}

export function formatPct(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '-';
  return `${formatNumber(value, digits)}%`;
}

/** Compact form for large totals (EENS, users) on KPI cards. */
export function formatCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${formatNumber(value / 1_000_000_000, 2)}B`;
  if (abs >= 1_000_000) return `${formatNumber(value / 1_000_000, 2)}M`;
  if (abs >= 10_000) return `${formatNumber(value / 1_000, 1)}k`;
  return formatInt(value);
}

export function formatPower(kva: number): string {
  return `${formatNumber(kva, kva % 1 === 0 ? 0 : 1)} kVA`;
}

export function formatEens(kwh: number): string {
  return `${formatInt(kwh)} kWh`;
}

export function formatBurningRate(rate: number): string {
  return formatNumber(rate, 1);
}

export function formatScore(score: number): string {
  return formatNumber(score, 1);
}

/** Correlation coefficients always carry a sign - the direction is the point. */
export function formatCorrelation(r: number): string {
  if (!Number.isFinite(r)) return '-';
  const sign = r > 0 ? '+' : r < 0 ? '-' : '';
  return `${sign}${Math.abs(r).toFixed(3)}`;
}

/** 1 -> "1st", 2 -> "2nd"... for the "higher than 98% of the fleet" sentences. */
export function formatOrdinal(value: number): string {
  const n = Math.round(value);
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** Risk level -> CSS variable name. Always rendered WITH the text label. */
export const RISK_LEVEL_COLOR_VAR: Readonly<Record<RiskLevel, string>> = {
  LOW: 'var(--risk-low)',
  MEDIUM: 'var(--risk-medium)',
  HIGH: 'var(--risk-high)',
  CRITICAL: 'var(--risk-critical)',
};

export function riskLevelColor(level: RiskLevel): string {
  return RISK_LEVEL_COLOR_VAR[level];
}

export function yesNo(value: number | boolean): string {
  return value === 1 || value === true ? 'Yes' : 'No';
}

export function burnedLabel(burned: number): string {
  return burned === 1 ? 'Burned 2020' : 'Not burned';
}

/** "n = 1,234" plus a low-sample marker where the group is too small to read. */
export function sampleLabel(n: number, lowSample: boolean): string {
  return lowSample ? `n = ${formatInt(n)} (low sample)` : `n = ${formatInt(n)}`;
}
