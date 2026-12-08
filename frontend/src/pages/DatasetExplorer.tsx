/**
 * pages/DatasetExplorer.tsx
 *
 * The raw table: all 16 original columns plus ID, Risk Score and Risk Level.
 *
 * Original CSV headers appear in column tooltips and are used verbatim in the
 * CSV export, so an exported file can be diffed against the source dataset.
 */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Columns3, Download } from 'lucide-react';

import {
  useDatasetMetadata,
  useFilterOptions,
  useTransformers,
} from '@/hooks/queries';
import { useFilters } from '@/hooks/useFilters';
import { ActiveFilterChips, FilterPanel } from '@/components/Filters/FilterPanel';
import {
  DataQualityNote,
  Panel,
  QueryState,
  RiskBadge,
  Skeleton,
  Tag,
} from '@/components/common';
import { COLUMN_META, originalHeader } from '@/data/columnMeta';
import { numericField } from '@/utils/fields';
import type { Transformer, TransformerSortField } from '@/types/transformer';
import { formatInt, formatNumber } from '@/utils/formatters';

/** Column set: ID + the 16 source columns + the two derived ones. */
interface ExplorerColumn {
  readonly key: string;
  readonly label: string;
  readonly header: string;
  readonly derived: boolean;
  readonly sortField?: TransformerSortField;
}

const COLUMNS: readonly ExplorerColumn[] = [
  { key: 'id', label: 'ID', header: '(row-order ID, not in the CSV)', derived: true, sortField: 'id' },
  ...COLUMN_META.map((meta) => ({
    key: meta.field,
    label: meta.label,
    header: meta.originalHeader,
    derived: false,
    sortField: (
      ['power', 'users', 'eens', 'burningRate', 'criticality', 'location',
       'ddtMax', 'ddtAvg', 'selfProtection', 'kmLt', 'burned'] as const
    ).includes(meta.field as never)
      ? (meta.field as TransformerSortField)
      : undefined,
  })),
  { key: 'riskScore', label: 'Risk Score', header: '(computed)', derived: true, sortField: 'riskScore' },
  { key: 'riskLevel', label: 'Risk Level', header: '(computed)', derived: true },
];

function cellValue(t: Transformer, key: string): string {
  if (key === 'id') return t.id;
  if (key === 'riskScore') return t.risk.score.toFixed(1);
  if (key === 'riskLevel') return t.risk.level;
  if (key === 'clientType') return t.clientType;
  if (key === 'installationType') return t.installationType;
  const value = numericField(t, key);
  return Number.isInteger(value) ? String(value) : formatNumber(value, 4);
}

/** Exports with the ORIGINAL headers so the file lines up with the source CSV. */
function exportCsv(rows: readonly Transformer[], visible: readonly ExplorerColumn[]): void {
  const escape = (value: string): string =>
    /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

  const header = visible
    .map((column) => escape(column.derived ? column.label : originalHeader(column.key)))
    .join(',');
  const body = rows
    .map((row) => visible.map((column) => escape(cellValue(row, column.key))).join(','))
    .join('\n');

  const blob = new Blob([`${header}\n${body}\n`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `transformers_filtered_${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

export default function DatasetExplorerPage(): JSX.Element {
  const { filters } = useFilters();
  const options = useFilterOptions();
  const meta = useDatasetMetadata();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sortBy, setSortBy] = useState<TransformerSortField>('riskScore');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [showColumns, setShowColumns] = useState(false);

  const query = useTransformers({ filters, sortBy, sortDir, page, pageSize });

  const visibleColumns = useMemo(
    () => COLUMNS.filter((column) => !hidden.has(column.key)),
    [hidden],
  );

  const toggleColumn = (key: string): void => {
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSort = (column: ExplorerColumn): void => {
    if (column.sortField === undefined) return;
    if (sortBy === column.sortField) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else {
      setSortBy(column.sortField);
      setSortDir('desc');
    }
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <FilterPanel options={options.data} />
      <ActiveFilterChips resultCount={query.data?.total} />

      {/* ------------------------------------------------- metadata card */}
      <QueryState query={meta} skeleton={<Skeleton rows={2} />}>
        {(m) => (
          <Panel label="Dataset Metadata">
            <div className="grid gap-3 text-[11px] sm:grid-cols-3 lg:grid-cols-6">
              {[
                ['Rows loaded', `${formatInt(m.loadedRowCount)} of ${formatInt(m.totalRowCount)}`],
                ['Columns', `${m.columnCount} source + 3 derived`],
                ['Year', String(m.datasetYear)],
                ['Data mode', m.dataMode === 'demo-local-snapshot' ? 'Demo / local snapshot' : 'Live backend'],
                ['Duplicate rows flagged', formatInt(m.quality.duplicateRowCount)],
                ['Suspect km values', formatInt(m.quality.kmLtSuspectCount)],
              ].map(([label, value]) => (
                <div key={label}>
                  <p className="micro-label">{label}</p>
                  <p className="numeral">{value}</p>
                </div>
              ))}
            </div>
            <div className="mt-3 space-y-1.5">
              <DataQualityNote>
                {formatInt(m.quality.kmLtSuspectCount)} rows have &quot;km of network LT&quot; above
                1,000 km, which is physically implausible and looks like a decimal-separator
                artifact. The raw value is kept, flagged, and excluded from the risk score.
              </DataQualityNote>
              <DataQualityNote>
                {formatInt(m.quality.duplicateRowCount)} rows are exact duplicates of another row.
                The dataset has no ID column, so identical rows may be genuinely different
                transformers - they are flagged, never dropped.
              </DataQualityNote>
            </div>
          </Panel>
        )}
      </QueryState>

      {/* ----------------------------------------------------- the table */}
      <Panel
        label="Dataset Explorer"
        note="Hover a column header to see the original CSV header. Export writes those original headers."
        actions={
          <div className="flex items-center gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowColumns((v) => !v)}
                aria-expanded={showColumns}
                className="flex items-center gap-1 rounded-sm border px-2 py-1 text-[10px]"
                style={{ borderColor: 'var(--edge-strong)' }}
              >
                <Columns3 size={11} aria-hidden />
                Columns ({visibleColumns.length}/{COLUMNS.length})
              </button>
              {showColumns && (
                <div
                  className="absolute right-0 z-20 mt-1 max-h-[320px] w-[240px] overflow-y-auto rounded-sm border p-2"
                  style={{ borderColor: 'var(--edge-strong)', backgroundColor: 'var(--panel)' }}
                >
                  {COLUMNS.map((column) => (
                    <label
                      key={column.key}
                      className="flex items-center gap-2 py-0.5 text-[11px]"
                      title={column.header}
                    >
                      <input
                        type="checkbox"
                        checked={!hidden.has(column.key)}
                        onChange={() => toggleColumn(column.key)}
                      />
                      <span className="truncate">{column.label}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => exportCsv(query.data?.items ?? [], visibleColumns)}
              disabled={(query.data?.items.length ?? 0) === 0}
              className="flex items-center gap-1 rounded-sm border px-2 py-1 text-[10px] disabled:opacity-40"
              style={{ borderColor: 'var(--edge-strong)' }}
              title="Exports the rows on this page with the original CSV headers"
            >
              <Download size={11} aria-hidden />
              Export CSV
            </button>
          </div>
        }
      >
        <QueryState
          query={query}
          skeleton={<Skeleton rows={10} />}
          isEmpty={(p) => p.items.length === 0}
          emptyMessage="No transformers match these filters."
        >
          {(p) => (
            <div className="space-y-3">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[10px]">
                  <thead>
                    <tr className="border-b" style={{ borderColor: 'var(--edge-strong)' }}>
                      {visibleColumns.map((column) => (
                        <th
                          key={column.key}
                          scope="col"
                          title={`Original header: ${column.header}`}
                          className="whitespace-nowrap px-2 pb-2 text-left font-normal"
                          aria-sort={
                            sortBy === column.sortField
                              ? sortDir === 'asc'
                                ? 'ascending'
                                : 'descending'
                              : 'none'
                          }
                        >
                          <button
                            type="button"
                            onClick={() => handleSort(column)}
                            disabled={column.sortField === undefined}
                            className="micro-label hover:underline disabled:cursor-default disabled:no-underline"
                            style={{
                              color: sortBy === column.sortField ? 'var(--accent)' : undefined,
                            }}
                          >
                            {column.label}
                            {sortBy === column.sortField && (sortDir === 'asc' ? ' ^' : ' v')}
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {p.items.map((row) => (
                      <tr
                        key={row.id}
                        className="border-b hover:bg-panel-alt"
                        style={{ borderColor: 'var(--edge)' }}
                      >
                        {visibleColumns.map((column) => (
                          <td key={column.key} className="whitespace-nowrap px-2 py-1">
                            {column.key === 'id' ? (
                              <Link
                                to={`/transformers/${row.id}`}
                                className="numeral underline-offset-2 hover:underline"
                                style={{ color: 'var(--accent)' }}
                              >
                                {row.id}
                              </Link>
                            ) : column.key === 'riskLevel' ? (
                              <RiskBadge level={row.risk.level} />
                            ) : column.key === 'kmLt' && row.kmLtSuspect ? (
                              <span
                                className="numeral"
                                style={{ color: 'var(--accent-warm)' }}
                                title="Above the 1,000 km plausibility limit - excluded from the risk score"
                              >
                                {cellValue(row, column.key)} !
                              </span>
                            ) : (
                              <span className="numeral">{cellValue(row, column.key)}</span>
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="numeral text-[11px]" style={{ color: 'var(--ink-dim)' }}>
                  {formatInt(p.total)} rows · page {p.page} of {p.totalPages}
                  {p.items.some((r) => r.isDuplicate) && (
                    <span className="ml-2">
                      <Tag tone="warn">duplicates on this page</Tag>
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-2">
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setPage(1);
                    }}
                    className="rounded-sm border bg-transparent px-1 py-1 font-mono text-[11px]"
                    style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
                  >
                    {[10, 25, 50, 100].map((size) => (
                      <option key={size} value={size}>
                        {size} rows
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setPage((v) => Math.max(1, v - 1))}
                    disabled={p.page <= 1}
                    className="rounded-sm border px-2 py-1 text-[10px] disabled:opacity-40"
                    style={{ borderColor: 'var(--edge-strong)' }}
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    onClick={() => setPage((v) => v + 1)}
                    disabled={p.page >= p.totalPages}
                    className="rounded-sm border px-2 py-1 text-[10px] disabled:opacity-40"
                    style={{ borderColor: 'var(--edge-strong)' }}
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          )}
        </QueryState>
      </Panel>
    </div>
  );
}
