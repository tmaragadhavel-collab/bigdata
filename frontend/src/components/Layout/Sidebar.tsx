/**
 * components/Layout/Sidebar.tsx
 *
 * Collapsible navigation, icons-only on tablet. The lower block mirrors the
 * "cluster infrastructure" panel from the reference dashboard - but every row
 * states what is actually true today (local, simulated, planned) rather than
 * inventing node counts and ingestion rates.
 */

import { NavLink } from 'react-router-dom';

import { useBackendHealth } from '@/hooks/useBackendHealth';
import {
  AlertTriangle,
  BarChart3,
  Database,
  GitBranch,
  Info,
  LayoutDashboard,
  MapPin,
  PanelLeftClose,
  PanelLeftOpen,
  ScatterChart,
  ShieldAlert,
  Brain,
  Table2,
  Upload,
  Zap,
} from 'lucide-react';

export interface NavItem {
  readonly to: string;
  readonly label: string;
  readonly icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/transformers', label: 'Transformers', icon: Table2 },
  { to: '/upload', label: 'Dataset Upload', icon: Upload },
  { to: '/risk', label: 'Risk Analysis', icon: ShieldAlert },
  { to: '/factors', label: 'Factor Analysis', icon: ScatterChart },
  { to: '/ml', label: 'ML Training', icon: Brain },
  { to: '/locations', label: 'Location Analysis', icon: MapPin },
  { to: '/alerts', label: 'Alerts', icon: AlertTriangle },
  { to: '/dataset', label: 'Dataset Explorer', icon: Database },
  { to: '/pipeline', label: 'Big Data Pipeline', icon: GitBranch },
  { to: '/system', label: 'System Info', icon: Info },
];

/**
 * Infrastructure status rows are DERIVED from the backend health check, never
 * hardcoded, so this panel cannot claim a cluster is running when it is not.
 */
function useInfrastructureRows(): readonly { label: string; value: string; live: boolean }[] {
  const health = useBackendHealth();
  const h = health.data;
  return [

    {
      label: 'MongoDB',
      value: h === undefined ? 'offline' : h.mongodb.ok ? 'active' : 'error',
      live: h?.mongodb.ok === true,
    },
    {
      label: 'HDFS',
      value: h === undefined ? 'offline' : h.hdfs.ok ? 'active' : 'error',
      live: h?.hdfs.ok === true,
    },
    {
      label: 'PySpark',
      value: h === undefined ? 'offline' : h.spark.ok ? 'active' : 'error',
      live: h?.spark.ok === true,
    },
  ];
}

export function Sidebar({
  collapsed,
  onToggle,
  loadedCount,
}: {
  collapsed: boolean;
  onToggle: () => void;
  loadedCount: number | undefined;
}): JSX.Element {
  const infrastructure = useInfrastructureRows();

  return (
    <nav
      aria-label="Main navigation"
      className={`flex shrink-0 flex-col border-r transition-[width] duration-200 ${
        collapsed ? 'w-[60px]' : 'w-[218px]'
      }`}
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--panel)' }}
    >
      <div
        className="flex h-[58px] items-center gap-2 border-b px-3"
        style={{ borderColor: 'var(--edge)' }}
      >
        <Zap size={20} className="shrink-0" style={{ color: 'var(--accent)' }} aria-hidden />
        {!collapsed && (
          <div className="min-w-0 leading-tight">
            <p className="truncate font-mono text-xs font-semibold tracking-wide">
              GRID RISK
            </p>
            <p className="truncate text-[10px]" style={{ color: 'var(--ink-faint)' }}>
              Analytics node v1.0
            </p>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto py-3">
        {!collapsed && <p className="micro-label px-3 pb-2">Operations</p>}
        <ul className="space-y-0.5 px-2">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <NavLink
                to={to}
                end={to === '/'}
                title={collapsed ? label : undefined}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-sm px-2 py-2 text-xs transition-colors ${
                    isActive ? 'font-medium' : ''
                  }`
                }
                style={({ isActive }) => ({
                  backgroundColor: isActive ? 'var(--panel-alt)' : 'transparent',
                  color: isActive ? 'var(--accent)' : 'var(--ink-dim)',
                  boxShadow: isActive ? 'inset 2px 0 0 var(--accent)' : 'none',
                })}
              >
                <Icon size={15} className="shrink-0" aria-hidden />
                {!collapsed && <span className="truncate">{label}</span>}
              </NavLink>
            </li>
          ))}
        </ul>

        {!collapsed && (
          <>
            <p className="micro-label px-3 pb-2 pt-5">Infrastructure</p>
            <ul className="space-y-1.5 px-3">
              {infrastructure.map((row) => (
                <li key={row.label} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="led shrink-0"
                      style={{
                        backgroundColor: row.live ? 'var(--risk-low)' : 'var(--ink-faint)',
                        color: row.live ? 'var(--risk-low)' : 'var(--ink-faint)',
                      }}
                      aria-hidden
                    />
                    <span className="truncate text-[11px]" style={{ color: 'var(--ink-dim)' }}>
                      {row.label}
                    </span>
                  </span>
                  <span
                    className="numeral shrink-0 text-[10px]"
                    style={{ color: row.live ? 'var(--risk-low)' : 'var(--ink-faint)' }}
                  >
                    {row.value}
                  </span>
                </li>
              ))}
            </ul>
            {loadedCount !== undefined && (
              <div className="mt-4 px-3">
                <p className="micro-label mb-1">Records in memory</p>
                <p className="numeral text-sm" style={{ color: 'var(--accent)' }}>
                  {loadedCount.toLocaleString('en-US')}
                </p>
              </div>
            )}
          </>
        )}
      </div>

      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="flex items-center gap-2 border-t px-3 py-2.5 text-[11px] transition-colors hover:bg-panel-alt"
        style={{ borderColor: 'var(--edge)', color: 'var(--ink-faint)' }}
      >
        {collapsed ? (
          <PanelLeftOpen size={15} aria-hidden />
        ) : (
          <>
            <PanelLeftClose size={15} aria-hidden />
            <span>Collapse</span>
          </>
        )}
        <span className="sr-only">{collapsed ? 'Expand sidebar' : 'Collapse sidebar'}</span>
      </button>
    </nav>
  );
}

export { BarChart3 };
