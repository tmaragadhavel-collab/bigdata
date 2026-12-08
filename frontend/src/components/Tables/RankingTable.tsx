/**
 * components/Tables/RankingTable.tsx
 *
 * The Transformer Risk Ranking table - the equivalent of the reference
 * dashboard's "Top Viral Posts Stream", minus the fabricated prediction column.
 *
 * Sorting and paging are passed to the provider (server-style), not done on a
 * client-side copy of the fleet: once Hive is behind this, the browser will only
 * ever hold one page.
 */

import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';

import type {
  Paged,
  SortDirection,
  Transformer,
  TransformerSortField,
} from '@/types/transformer';
import { RiskBadge } from '@/components/common';
import { burnedLabel, formatInt, formatNumber } from '@/utils/formatters';
import { locationLabel } from '@/data/columnMeta';

interface Column {
  readonly key: TransformerSortField | 'rank' | 'status';
  readonly label: string;
  readonly sortable: boolean;
  readonly align?: 'right';
  readonly hideBelow?: 'lg' | 'xl';
}

const COLUMNS: readonly Column[] = [
  { key: 'rank', label: '#', sortable: false },
  { key: 'id', label: 'Transformer ID', sortable: true },
  { key: 'location', label: 'Location', sortable: true, hideBelow: 'lg' },
  { key: 'power', label: 'Power (kVA)', sortable: true, align: 'right' },
  { key: 'users', label: 'Users', sortable: true, align: 'right', hideBelow: 'lg' },
  { key: 'criticality', label: 'Crit.', sortable: true, align: 'right', hideBelow: 'xl' },
  { key: 'burningRate', label: 'Burn rate', sortable: true, align: 'right', hideBelow: 'xl' },
  { key: 'eens', label: 'EENS (kWh)', sortable: true, align: 'right', hideBelow: 'lg' },
  { key: 'riskScore', label: 'Risk score', sortable: true, align: 'right' },
  { key: 'status', label: 'Status', sortable: false },
];

const PAGE_SIZES = [10, 25, 50, 100];

export function RankingTable({
  page,
  pageNumber,
  pageSize,
  sortBy,
  sortDir,
  onSort,
  onPage,
  onPageSize,
}: {
  page: Paged<Transformer>;
  pageNumber: number;
  pageSize: number;
  sortBy: TransformerSortField;
  sortDir: SortDirection;
  onSort: (field: TransformerSortField) => void;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}): JSX.Element {
  const firstRank = (page.page - 1) * page.pageSize;

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[11px]">
          <caption className="sr-only">
            Transformer risk ranking, sorted by {sortBy} {sortDir}ending
          </caption>
          <thead>
            <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
              {COLUMNS.map((col) => {
                const active = col.sortable && sortBy === col.key;
                const hideClass =
                  col.hideBelow === 'lg'
                    ? 'hidden lg:table-cell'
                    : col.hideBelow === 'xl'
                      ? 'hidden xl:table-cell'
                      : '';
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    className={`px-2 pb-2 pt-1 font-normal ${
                      col.align === 'right' ? 'text-right' : 'text-left'
                    } ${hideClass}`}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        onClick={() => onSort(col.key as TransformerSortField)}
                        className="micro-label inline-flex items-center gap-1 hover:underline"
                        style={{ color: active ? 'var(--accent)' : undefined }}
                      >
                        {col.label}
                        {active &&
                          (sortDir === 'asc' ? (
                            <ArrowUp size={10} aria-hidden />
                          ) : (
                            <ArrowDown size={10} aria-hidden />
                          ))}
                      </button>
                    ) : (
                      <span className="micro-label">{col.label}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {page.items.map((t, index) => (
              <tr
                key={t.id}
                className="border-b transition-colors hover:bg-panel-alt"
                style={{ borderColor: 'var(--edge)' }}
              >
                <td className="numeral px-2 py-1.5" style={{ color: 'var(--ink-faint)' }}>
                  {formatInt(firstRank + index + 1)}
                </td>
                <td className="px-2 py-1.5">
                  <Link
                    to={`/transformers/${t.id}`}
                    className="numeral underline-offset-2 hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    {t.id}
                  </Link>
                </td>
                <td className="numeral hidden px-2 py-1.5 lg:table-cell">
                  {locationLabel(t.location)}
                </td>
                <td className="numeral px-2 py-1.5 text-right">{formatNumber(t.power, 1)}</td>
                <td className="numeral hidden px-2 py-1.5 text-right lg:table-cell">
                  {formatInt(t.users)}
                </td>
                <td className="numeral hidden px-2 py-1.5 text-right xl:table-cell">
                  {t.criticality}
                </td>
                <td className="numeral hidden px-2 py-1.5 text-right xl:table-cell">
                  {formatNumber(t.burningRate, 1)}
                </td>
                <td className="numeral hidden px-2 py-1.5 text-right lg:table-cell">
                  {formatInt(t.eens)}
                </td>
                <td className="px-2 py-1.5 text-right">
                  <RiskBadge level={t.risk.level} score={t.risk.score} />
                </td>
                <td className="px-2 py-1.5">
                  <span
                    className="numeral text-[10px]"
                    style={{
                      color: t.burned === 1 ? 'var(--risk-critical)' : 'var(--ink-faint)',
                    }}
                  >
                    {burnedLabel(t.burned)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="numeral text-[11px]" style={{ color: 'var(--ink-dim)' }}>
          {formatInt(page.total)} transformers · page {formatInt(page.page)} of{' '}
          {formatInt(page.totalPages)}
        </span>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--ink-faint)' }}>
            Rows
            <select
              value={pageSize}
              onChange={(e) => onPageSize(Number(e.target.value))}
              className="rounded-sm border bg-transparent px-1 py-1 font-mono text-[11px]"
              style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={() => onPage(pageNumber - 1)}
            disabled={page.page <= 1}
            className="rounded-sm border p-1 disabled:opacity-40"
            style={{ borderColor: 'var(--edge-strong)' }}
            aria-label="Previous page"
          >
            <ChevronLeft size={13} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => onPage(pageNumber + 1)}
            disabled={page.page >= page.totalPages}
            className="rounded-sm border p-1 disabled:opacity-40"
            style={{ borderColor: 'var(--edge-strong)' }}
            aria-label="Next page"
          >
            <ChevronRight size={13} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Compact top-N table for the dashboard. */
export function TopRiskTable({
  rows,
}: {
  rows: readonly { rank: number; transformer: Transformer }[];
}): JSX.Element {
  return (
    <table className="w-full border-collapse text-[11px]">
      <thead>
        <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
          <th scope="col" className="micro-label px-1 pb-2 text-left font-normal">#</th>
          <th scope="col" className="micro-label px-1 pb-2 text-left font-normal">ID</th>
          <th scope="col" className="micro-label px-1 pb-2 text-right font-normal">kVA</th>
          <th scope="col" className="micro-label px-1 pb-2 text-right font-normal">Users</th>
          <th scope="col" className="micro-label px-1 pb-2 text-right font-normal">Score</th>
          <th scope="col" className="micro-label px-1 pb-2 text-left font-normal">Status</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ rank, transformer }) => (
          <tr
            key={transformer.id}
            className="border-b transition-colors hover:bg-panel-alt"
            style={{ borderColor: 'var(--edge)' }}
          >
            <td className="numeral px-1 py-1.5" style={{ color: 'var(--ink-faint)' }}>
              {rank}
            </td>
            <td className="px-1 py-1.5">
              <Link
                to={`/transformers/${transformer.id}`}
                className="numeral underline-offset-2 hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                {transformer.id}
              </Link>
            </td>
            <td className="numeral px-1 py-1.5 text-right">
              {formatNumber(transformer.power, 0)}
            </td>
            <td className="numeral px-1 py-1.5 text-right">{formatInt(transformer.users)}</td>
            <td className="px-1 py-1.5 text-right">
              <RiskBadge level={transformer.risk.level} score={transformer.risk.score} />
            </td>
            <td className="px-1 py-1.5">
              <span
                className="numeral text-[10px]"
                style={{
                  color: transformer.burned === 1 ? 'var(--risk-critical)' : 'var(--ink-faint)',
                }}
              >
                {burnedLabel(transformer.burned)}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
