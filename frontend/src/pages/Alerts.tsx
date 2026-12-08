/**
 * pages/Alerts.tsx
 *
 * Maintenance alerts, generated entirely from computed data. Every alert shows
 * the RULE that produced it, so a reviewer can audit why it fired rather than
 * taking the severity on trust.
 */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Info, Search, ShieldAlert, TriangleAlert } from 'lucide-react';

import { useAlerts, useFilterOptions, useSummary } from '@/hooks/queries';
import { useFilters } from '@/hooks/useFilters';
import { ActiveFilterChips, FilterPanel } from '@/components/Filters/FilterPanel';
import { EmptyState, Panel, QueryState, Skeleton, Tag } from '@/components/common';
import type { Alert, AlertSeverity } from '@/types/transformer';
import { formatInt } from '@/utils/formatters';

const SEVERITIES: readonly AlertSeverity[] = ['Critical', 'High', 'Warning', 'Info'];

const SEVERITY_STYLE: Record<AlertSeverity, { color: string; icon: typeof ShieldAlert }> = {
  Critical: { color: 'var(--risk-critical)', icon: ShieldAlert },
  High: { color: 'var(--risk-high)', icon: TriangleAlert },
  Warning: { color: 'var(--risk-medium)', icon: AlertTriangle },
  Info: { color: 'var(--accent)', icon: Info },
};

function AlertCard({ alert }: { alert: Alert }): JSX.Element {
  const style = SEVERITY_STYLE[alert.severity];
  const Icon = style.icon;

  return (
    <li
      className="rounded-sm border p-3"
      style={{ borderColor: 'var(--edge)', borderLeft: `3px solid ${style.color}` }}
    >
      <div className="flex items-start gap-2">
        <Icon size={15} className="mt-0.5 shrink-0" style={{ color: style.color }} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="numeral text-[10px] uppercase tracking-wider"
              style={{ color: style.color }}
            >
              {alert.severity}
            </span>
            <h3 className="text-[12px] font-medium">{alert.title}</h3>
          </div>

          <p className="mt-1 text-[11px] leading-snug" style={{ color: 'var(--ink-dim)' }}>
            {alert.message}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Tag>{alert.rule}</Tag>
            {alert.entityType === 'transformer' && (
              <Link
                to={`/transformers/${alert.entityId}`}
                className="text-[10px] underline-offset-2 hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Open {alert.entityId}
              </Link>
            )}
            {alert.entityType === 'segment' && (
              <span className="numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
                segment {alert.entityId}
              </span>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

export default function AlertsPage(): JSX.Element {
  const { filters } = useFilters();
  const options = useFilterOptions();
  const summary = useSummary(filters);
  const alerts = useAlerts(filters);

  const [active, setActive] = useState<Set<AlertSeverity>>(new Set());
  const [search, setSearch] = useState('');

  const counts = useMemo(() => {
    const map = new Map<AlertSeverity, number>(SEVERITIES.map((s) => [s, 0]));
    for (const alert of alerts.data ?? []) {
      map.set(alert.severity, (map.get(alert.severity) ?? 0) + 1);
    }
    return map;
  }, [alerts.data]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (alerts.data ?? []).filter((alert) => {
      if (active.size > 0 && !active.has(alert.severity)) return false;
      if (needle === '') return true;
      return (
        alert.title.toLowerCase().includes(needle) ||
        alert.message.toLowerCase().includes(needle) ||
        alert.entityId.toLowerCase().includes(needle)
      );
    });
  }, [alerts.data, active, search]);

  const toggle = (severity: AlertSeverity): void => {
    setActive((current) => {
      const next = new Set(current);
      if (next.has(severity)) next.delete(severity);
      else next.add(severity);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <FilterPanel options={options.data} />
      <ActiveFilterChips resultCount={summary.data?.totalTransformers} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {SEVERITIES.map((severity) => {
          const style = SEVERITY_STYLE[severity];
          const Icon = style.icon;
          const selected = active.has(severity);
          return (
            <button
              key={severity}
              type="button"
              onClick={() => toggle(severity)}
              aria-pressed={selected}
              className="panel flex items-center gap-3 p-3 text-left transition-colors hover:bg-panel-alt"
              style={{ borderColor: selected ? style.color : 'var(--edge)' }}
            >
              <Icon size={18} style={{ color: style.color }} aria-hidden />
              <div>
                <p className="micro-label">{severity}</p>
                <p className="numeral text-xl font-semibold" style={{ color: style.color }}>
                  {formatInt(counts.get(severity) ?? 0)}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      <Panel
        label="Maintenance Alerts"
        note="Generated from the current selection. Every alert states the rule that produced it."
        actions={
          <label className="relative flex items-center">
            <Search
              size={12}
              className="pointer-events-none absolute left-2"
              style={{ color: 'var(--ink-faint)' }}
              aria-hidden
            />
            <span className="sr-only">Search alerts</span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search alerts"
              className="w-[180px] rounded-sm border bg-transparent py-1 pl-7 pr-2 text-[11px] outline-none"
              style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
            />
          </label>
        }
      >
        <QueryState
          query={alerts}
          skeleton={<Skeleton rows={6} height={48} />}
          isEmpty={(list) => list.length === 0}
          emptyMessage="No alerts for the current selection."
        >
          {() =>
            visible.length === 0 ? (
              <EmptyState message="No alerts match this severity filter or search." />
            ) : (
              <>
                <p className="mb-2 numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
                  Showing {formatInt(visible.length)} of {formatInt(alerts.data?.length ?? 0)} alerts
                  {active.size > 0 && ` · filtered to ${[...active].join(', ')}`}
                </p>
                <ul className="space-y-2">
                  {visible.map((alert) => (
                    <AlertCard key={alert.id} alert={alert} />
                  ))}
                </ul>
              </>
            )
          }
        </QueryState>
      </Panel>
    </div>
  );
}
