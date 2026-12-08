/**
 * components/Layout/TopBar.tsx
 *
 * Title, data-source indicator, record count, read timestamp, Refresh and the
 * theme toggle.
 *
 * The reference dashboard has a green "Live Data · updated 12 sec ago" pill
 * here. We must not: this is a historical 2020 dataset with no timestamps and
 * no sensor fields, so the timestamp shown is when the data was READ from
 * HDFS, and the indicator is hover-documented as historical rather than live.
 *
 * The old DEMO MODE badge was removed once the pipeline became real: the data
 * now comes from Parquet in HDFS, so the badge was stating something untrue.
 * The honesty statements it stood for are on the System Info page in full, and
 * the "not a validated failure-prediction model" line stays under every gauge.
 */

import { useState } from 'react';
import { Moon, RefreshCw, Sun } from 'lucide-react';

import type { DatasetMetadata } from '@/types/transformer';
import type { ThemeMode } from '@/utils/chartTheme';
import { formatClock, formatInt } from '@/utils/formatters';

export function TopBar({
  meta,
  theme,
  onToggleTheme,
  onRefresh,
}: {
  meta: DatasetMetadata | undefined;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onRefresh: () => Promise<void>;
}): JSX.Element {
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = (): void => {
    setRefreshing(true);
    void onRefresh().finally(() => setRefreshing(false));
  };

  return (
    <header
      className="flex h-[58px] shrink-0 items-center gap-4 border-b px-5"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--panel)' }}
    >
      <div className="min-w-0">
        <h1 className="truncate text-sm font-semibold leading-tight tracking-tight">
          Transformer Predictive Maintenance Dashboard
        </h1>
        <p className="truncate text-[11px]" style={{ color: 'var(--ink-dim)' }}>
          Big Data Analytics for Transformer Risk, Reliability &amp; Failure Prediction
        </p>
      </div>

      <div className="ml-auto flex items-center gap-3">
        {meta !== undefined && (
          <div
            className="hidden text-right lg:block"
            title={
              'Historical 2020 reliability dataset read from Parquet in HDFS. ' +
              'No timestamps, no sensor fields - this is not live telemetry. ' +
              `Read at ${formatClock(meta.loadedAt)}.`
            }
          >
            <p className="numeral text-[11px] leading-tight" style={{ color: 'var(--ink-dim)' }}>
              {meta.dataSourceLabel}
            </p>
            <p className="numeral text-[10px] leading-tight" style={{ color: 'var(--ink-faint)' }}>
              {formatInt(meta.loadedRowCount)} records · read {formatClock(meta.loadedAt)}
            </p>
          </div>
        )}

        <button
          type="button"
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-1.5 rounded-sm border px-2.5 py-1.5 text-[11px] transition-colors duration-150 hover:bg-panel-alt disabled:opacity-60"
          style={{ borderColor: 'var(--edge-strong)' }}
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} aria-hidden />
          Refresh
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="rounded-sm border p-1.5 transition-colors duration-150 hover:bg-panel-alt"
          style={{ borderColor: 'var(--edge-strong)' }}
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
        >
          {theme === 'dark' ? <Sun size={14} aria-hidden /> : <Moon size={14} aria-hidden />}
        </button>
      </div>
    </header>
  );
}
