/**
 * components/common/index.tsx
 *
 * The SCADA panel vocabulary every page is built from: thin-bordered panels,
 * uppercase micro-labels, monospace numerals, status LEDs, and the loading /
 * empty / error states that every query needs.
 */

import type { ReactNode } from 'react';
import { AlertTriangle, Info } from 'lucide-react';

import type { RiskLevel } from '@/types/transformer';
import { formatInt, riskLevelColor } from '@/utils/formatters';

/* ----------------------------------------------------------------- panels */

export function Panel({
  label,
  children,
  actions,
  note,
  className = '',
}: {
  label: string;
  children: ReactNode;
  actions?: ReactNode;
  note?: string;
  className?: string;
}): JSX.Element {
  return (
    <section className={`panel flex flex-col p-4 ${className}`}>
      <header className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="micro-label">{label}</h2>
          {note !== undefined && (
            <p className="mt-1 text-[11px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
              {note}
            </p>
          )}
        </div>
        {actions}
      </header>
      <div className="flex-1">{children}</div>
    </section>
  );
}

/* ----------------------------------------------------------------- states */

export function Skeleton({ rows = 3, height = 16 }: { rows?: number; height?: number }): JSX.Element {
  return (
    <div className="space-y-2" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="animate-pulse rounded-sm"
          style={{ backgroundColor: 'var(--panel-alt)', height, width: `${100 - i * 6}%` }}
        />
      ))}
    </div>
  );
}

export function ChartSkeleton({ height = 240 }: { height?: number }): JSX.Element {
  return (
    <div
      className="w-full animate-pulse rounded-sm"
      style={{ backgroundColor: 'var(--panel-alt)', height }}
      aria-busy="true"
      aria-label="Loading chart"
    />
  );
}

export function EmptyState({
  message = 'No transformers match these filters.',
}: {
  message?: string;
}): JSX.Element {
  return (
    <div
      className="flex h-full min-h-[120px] flex-col items-center justify-center gap-2 text-center"
      style={{ color: 'var(--ink-faint)' }}
    >
      <Info size={18} aria-hidden />
      <p className="text-xs">{message}</p>
    </div>
  );
}

export function ErrorState({ error }: { error: Error }): JSX.Element {
  return (
    <div role="alert" className="flex flex-col gap-2">
      <p className="flex items-center gap-2 text-sm font-semibold">
        <AlertTriangle size={16} style={{ color: 'var(--risk-critical)' }} aria-hidden />
        Could not load this panel
      </p>
      <pre
        className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed"
        style={{ color: 'var(--ink-dim)' }}
      >
        {error.message}
      </pre>
    </div>
  );
}

/**
 * One wrapper for the three states every query panel needs. Using it everywhere
 * is what stops a panel from silently rendering blank on error.
 */
export function QueryState<T>({
  query,
  skeleton,
  isEmpty,
  emptyMessage,
  children,
}: {
  query: { isPending: boolean; error: Error | null; data: T | undefined };
  skeleton?: ReactNode;
  isEmpty?: (data: T) => boolean;
  emptyMessage?: string;
  children: (data: T) => ReactNode;
}): JSX.Element {
  if (query.isPending) return <>{skeleton ?? <Skeleton />}</>;
  if (query.error !== null) return <ErrorState error={query.error} />;
  if (query.data === undefined) return <EmptyState message="No data returned." />;
  if (isEmpty?.(query.data) === true) return <EmptyState message={emptyMessage} />;
  return <>{children(query.data)}</>;
}

/* ----------------------------------------------------------------- badges */

/**
 * Risk level badge. The colour is ALWAYS accompanied by the level text - never
 * colour alone - which is both the project rule and the accessibility relief
 * the validated palette depends on.
 */
export function RiskBadge({
  level,
  score,
  size = 'sm',
}: {
  level: RiskLevel;
  score?: number;
  size?: 'sm' | 'lg';
}): JSX.Element {
  const color = riskLevelColor(level);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-sm border font-mono font-medium uppercase tracking-wider ${
        size === 'lg' ? 'px-2.5 py-1 text-xs' : 'px-1.5 py-0.5 text-[10px]'
      }`}
      style={{ borderColor: color, color }}
    >
      <span className="led" style={{ backgroundColor: color, color }} aria-hidden />
      {level}
      {score !== undefined && <span className="tabular-nums">{score.toFixed(1)}</span>}
    </span>
  );
}

export function Tag({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'warn' | 'accent';
}): JSX.Element {
  const color =
    tone === 'warn'
      ? 'var(--accent-warm)'
      : tone === 'accent'
        ? 'var(--accent)'
        : 'var(--ink-faint)';
  return (
    <span
      className="inline-flex items-center rounded-sm border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider"
      style={{ borderColor: color, color }}
    >
      {children}
    </span>
  );
}

/** Marks a group too small to read anything into (n < 30). */
export function LowSampleTag({ n }: { n: number }): JSX.Element {
  return <Tag tone="warn">low sample · n={formatInt(n)}</Tag>;
}

/* ------------------------------------------------------------ data quality */

export function DataQualityNote({ children }: { children: ReactNode }): JSX.Element {
  return (
    <p
      className="flex items-start gap-1.5 text-[11px] leading-snug"
      style={{ color: 'var(--accent-warm)' }}
    >
      <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/**
 * The honesty footnote under every gauge and risk surface.
 *
 * It used to describe a weighted formula. The score is now a model
 * probability, so the caveat changed with it: the model does discriminate
 * (held-out ROC AUC ~0.71), but the number is an uncalibrated score for a
 * historical label, not a probability of future failure.
 */
export function AnalyticalIndexNote(): JSX.Element {
  return (
    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ink-faint)' }}>
      Risk score is the trained model&apos;s predicted probability that a transformer matches
      the historical &quot;burned during 2020&quot; pattern, on a 0-100 scale. It is not
      calibrated and is not a forecast of future failure.
    </p>
  );
}
