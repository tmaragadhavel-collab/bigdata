/**
 * hooks/useFilters.tsx
 *
 * One filter state for the whole app, persisted in the URL query string so a
 * filtered view can be copied into a report or reopened during a demo and come
 * back identical.
 *
 * Draft vs applied: the panel edits a DRAFT, and only Apply commits it to the
 * URL. Without that split, every checkbox click would re-query the provider -
 * which is cheap against the cached fleet but would be a Hive round trip
 * once the backend is real.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router-dom';

import type {
  PowerRangeId,
  RiskLevel,
  TransformerFilters,
} from '@/types/transformer';
import { POWER_RANGES, RISK_LEVELS } from '@/utils/riskConfig';

const EMPTY: TransformerFilters = {};

interface FilterContextValue {
  /** Committed filters - what every query actually uses. */
  readonly filters: TransformerFilters;
  /** Uncommitted edits in the filter panel. */
  readonly draft: TransformerFilters;
  readonly setDraft: (next: TransformerFilters) => void;
  readonly apply: () => void;
  readonly reset: () => void;
  /** Commit immediately, bypassing the draft (chart click-through, chips). */
  readonly applyNow: (next: TransformerFilters) => void;
  readonly activeCount: number;
  readonly isDirty: boolean;
}

const FilterContext = createContext<FilterContextValue | null>(null);

const VALID_POWER_RANGES = new Set<string>(POWER_RANGES.map((r) => r.id));
const VALID_RISK_LEVELS = new Set<string>(RISK_LEVELS);

function numberList(params: URLSearchParams, key: string): number[] | undefined {
  const values = params
    .getAll(key)
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));
  return values.length > 0 ? values : undefined;
}

function stringList(params: URLSearchParams, key: string): string[] | undefined {
  const values = params.getAll(key).filter((v) => v !== '');
  return values.length > 0 ? values : undefined;
}

/** URL -> filters. Unknown values are dropped rather than trusted. */
export function parseFilters(params: URLSearchParams): TransformerFilters {
  const riskLevels = stringList(params, 'riskLevel')?.filter((v) =>
    VALID_RISK_LEVELS.has(v),
  ) as RiskLevel[] | undefined;

  const powerRanges = stringList(params, 'powerRange')?.filter((v) =>
    VALID_POWER_RANGES.has(v),
  ) as PowerRangeId[] | undefined;

  const burnedRaw = params.get('burned');
  const burningRateMin = params.get('burningRateMin');
  const burningRateMax = params.get('burningRateMax');
  const search = params.get('search');

  const filters: TransformerFilters = {
    locations: numberList(params, 'location'),
    riskLevels: riskLevels !== undefined && riskLevels.length > 0 ? riskLevels : undefined,
    powerRanges: powerRanges !== undefined && powerRanges.length > 0 ? powerRanges : undefined,
    criticality: numberList(params, 'criticality'),
    clientTypes: stringList(params, 'clientType'),
    installationTypes: stringList(params, 'installationType'),
    airNetwork: numberList(params, 'airNetwork'),
    selfProtection: numberList(params, 'selfProtection'),
    burned: burnedRaw === '1' ? true : burnedRaw === '0' ? false : undefined,
    burningRateMin:
      burningRateMin !== null && Number.isFinite(Number(burningRateMin))
        ? Number(burningRateMin)
        : undefined,
    burningRateMax:
      burningRateMax !== null && Number.isFinite(Number(burningRateMax))
        ? Number(burningRateMax)
        : undefined,
    search: search !== null && search.trim() !== '' ? search.trim() : undefined,
  };

  // Strip undefined keys so the object is a stable TanStack Query cache key.
  return Object.fromEntries(
    Object.entries(filters).filter(([, v]) => v !== undefined),
  ) as TransformerFilters;
}

/** filters -> URL. Keeps non-filter params (e.g. page) untouched. */
function writeFilters(
  filters: TransformerFilters,
  existing: URLSearchParams,
): URLSearchParams {
  const next = new URLSearchParams(existing);
  for (const key of [
    'location', 'riskLevel', 'powerRange', 'criticality', 'clientType',
    'installationType', 'airNetwork', 'selfProtection', 'burned',
    'burningRateMin', 'burningRateMax', 'search',
  ]) {
    next.delete(key);
  }

  const appendAll = (key: string, values: readonly (string | number)[] | undefined): void => {
    if (values === undefined) return;
    for (const value of values) next.append(key, String(value));
  };

  appendAll('location', filters.locations);
  appendAll('riskLevel', filters.riskLevels);
  appendAll('powerRange', filters.powerRanges);
  appendAll('criticality', filters.criticality);
  appendAll('clientType', filters.clientTypes);
  appendAll('installationType', filters.installationTypes);
  appendAll('airNetwork', filters.airNetwork);
  appendAll('selfProtection', filters.selfProtection);
  if (filters.burned !== undefined) next.set('burned', filters.burned ? '1' : '0');
  if (filters.burningRateMin !== undefined) {
    next.set('burningRateMin', String(filters.burningRateMin));
  }
  if (filters.burningRateMax !== undefined) {
    next.set('burningRateMax', String(filters.burningRateMax));
  }
  if (filters.search !== undefined) next.set('search', filters.search);

  return next;
}

export function countActiveFilters(filters: TransformerFilters): number {
  let count = 0;
  for (const value of Object.values(filters)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) count += value.length > 0 ? 1 : 0;
    else count += 1;
  }
  return count;
}

export function FilterProvider({ children }: { children: ReactNode }): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams();

  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  const [draft, setDraft] = useState<TransformerFilters>(filters);

  // Keep the draft in step when the URL changes from outside the panel
  // (back button, a chart click-through, a shared link).
  useEffect(() => {
    setDraft(filters);
  }, [filters]);

  const commit = useCallback(
    (next: TransformerFilters) => {
      setSearchParams((current) => writeFilters(next, current), { replace: false });
    },
    [setSearchParams],
  );

  const apply = useCallback(() => {
    commit(draft);
  }, [commit, draft]);

  const reset = useCallback(() => {
    setDraft(EMPTY);
    commit(EMPTY);
  }, [commit]);

  const applyNow = useCallback(
    (next: TransformerFilters) => {
      setDraft(next);
      commit(next);
    },
    [commit],
  );

  const value = useMemo<FilterContextValue>(
    () => ({
      filters,
      draft,
      setDraft,
      apply,
      reset,
      applyNow,
      activeCount: countActiveFilters(filters),
      isDirty: JSON.stringify(draft) !== JSON.stringify(filters),
    }),
    [filters, draft, apply, reset, applyNow],
  );

  return <FilterContext.Provider value={value}>{children}</FilterContext.Provider>;
}

export function useFilters(): FilterContextValue {
  const context = useContext(FilterContext);
  if (context === null) {
    throw new Error('useFilters must be used inside <FilterProvider>');
  }
  return context;
}
