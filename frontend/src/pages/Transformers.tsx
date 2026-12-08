/**
 * pages/Transformers.tsx
 *
 * The full Transformer Risk Ranking. Sort, page size and page number live in the
 * URL alongside the filters, so any view here is a shareable link.
 */

import { useSearchParams } from 'react-router-dom';

import type { SortDirection, TransformerSortField } from '@/types/transformer';
import { useFilterOptions, useTransformers } from '@/hooks/queries';
import { useFilters } from '@/hooks/useFilters';
import { ActiveFilterChips, FilterPanel } from '@/components/Filters/FilterPanel';
import { RankingTable } from '@/components/Tables/RankingTable';
import { Panel, QueryState, Skeleton } from '@/components/common';

const SORT_FIELDS = new Set<string>([
  'riskScore', 'id', 'location', 'power', 'users', 'eens',
  'burningRate', 'criticality', 'burned', 'ddtMax', 'ddtAvg',
  'selfProtection', 'kmLt',
]);

export default function TransformersPage(): JSX.Element {
  const { filters } = useFilters();
  const [params, setParams] = useSearchParams();
  const options = useFilterOptions();

  const sortParam = params.get('sort');
  const sortBy: TransformerSortField =
    sortParam !== null && SORT_FIELDS.has(sortParam)
      ? (sortParam as TransformerSortField)
      : 'riskScore';
  const sortDir: SortDirection = params.get('dir') === 'asc' ? 'asc' : 'desc';
  const pageNumber = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const pageSize = Math.max(1, Number(params.get('pageSize') ?? '25') || 25);

  const query = useTransformers({ filters, sortBy, sortDir, page: pageNumber, pageSize });

  const setParam = (patch: Record<string, string>): void => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(patch)) next.set(key, value);
      return next;
    });
  };

  const handleSort = (field: TransformerSortField): void => {
    // Clicking the active column flips direction; a new column starts descending
    // (highest first), which is what a risk ranking is normally read for.
    const nextDir: SortDirection = sortBy === field && sortDir === 'desc' ? 'asc' : 'desc';
    setParam({ sort: field, dir: nextDir, page: '1' });
  };

  return (
    <div className="space-y-4">
      <FilterPanel options={options.data} />
      <ActiveFilterChips resultCount={query.data?.total} />

      <Panel
        label="Transformer Risk Ranking"
        note="Ranked by Analytical Risk Score, ties broken by burning rate, then EENS, then ID. Click a row's ID for the full breakdown."
      >
        <QueryState
          query={query}
          skeleton={<Skeleton rows={10} />}
          isEmpty={(page) => page.items.length === 0}
          emptyMessage="No transformers match these filters."
        >
          {(page) => (
            <RankingTable
              page={page}
              pageNumber={pageNumber}
              pageSize={pageSize}
              sortBy={sortBy}
              sortDir={sortDir}
              onSort={handleSort}
              onPage={(p) => setParam({ page: String(Math.max(1, p)) })}
              onPageSize={(size) => setParam({ pageSize: String(size), page: '1' })}
            />
          )}
        </QueryState>
      </Panel>
    </div>
  );
}
