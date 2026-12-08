/**
 * components/Filters/FilterPanel.tsx
 *
 * One row of controls above the charts, plus the active-filter chips.
 * Edits go to a draft; Apply commits to the URL (see hooks/useFilters).
 */

import { useState } from 'react';
import { Filter, RotateCcw, Search, X } from 'lucide-react';

import type { FilterOptions, TransformerFilters } from '@/types/transformer';
import { useFilters } from '@/hooks/useFilters';
import { POWER_RANGES, RISK_LEVELS } from '@/utils/riskConfig';
import { installationLabel, locationLabel } from '@/data/columnMeta';
import { formatInt } from '@/utils/formatters';

function toggleIn<T>(list: readonly T[] | undefined, value: T): T[] | undefined {
  const current = list ?? [];
  const next = current.includes(value)
    ? current.filter((v) => v !== value)
    : [...current, value];
  return next.length > 0 ? next : undefined;
}

function CheckGroup<T extends string | number>({
  label,
  options,
  selected,
  onToggle,
  renderLabel,
}: {
  label: string;
  options: readonly T[];
  selected: readonly T[] | undefined;
  onToggle: (value: T) => void;
  renderLabel?: (value: T) => string;
}): JSX.Element {
  return (
    <fieldset className="min-w-0">
      <legend className="micro-label mb-1.5">{label}</legend>
      <div className="flex flex-wrap gap-1">
        {options.map((option) => {
          const active = selected?.includes(option) ?? false;
          return (
            <button
              key={String(option)}
              type="button"
              onClick={() => onToggle(option)}
              aria-pressed={active}
              className="rounded-sm border px-1.5 py-1 text-[11px] transition-colors"
              style={{
                borderColor: active ? 'var(--accent)' : 'var(--edge-strong)',
                color: active ? 'var(--accent)' : 'var(--ink-dim)',
                backgroundColor: active ? 'var(--panel-alt)' : 'transparent',
              }}
            >
              {renderLabel?.(option) ?? String(option)}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function FilterPanel({ options }: { options: FilterOptions | undefined }): JSX.Element {
  const { draft, setDraft, apply, reset, isDirty, activeCount } = useFilters();
  const [open, setOpen] = useState(false);

  const update = (patch: Partial<TransformerFilters>): void => {
    setDraft({ ...draft, ...patch });
  };

  return (
    <section className="panel p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex items-center gap-1.5 rounded-sm border px-2 py-1.5 text-[11px] transition-colors hover:bg-panel-alt"
          style={{ borderColor: 'var(--edge-strong)' }}
        >
          <Filter size={13} aria-hidden />
          Filters
          {activeCount > 0 && (
            <span
              className="numeral rounded-sm px-1 text-[10px]"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
            >
              {activeCount}
            </span>
          )}
        </button>

        <label className="relative flex min-w-[180px] flex-1 items-center">
          <Search
            size={13}
            className="pointer-events-none absolute left-2"
            style={{ color: 'var(--ink-faint)' }}
            aria-hidden
          />
          <span className="sr-only">Search by transformer ID</span>
          <input
            type="search"
            value={draft.search ?? ''}
            onChange={(e) =>
              update({ search: e.target.value === '' ? undefined : e.target.value })
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter') apply();
            }}
            placeholder="Search transformer ID, e.g. TR-00042"
            className="w-full rounded-sm border bg-transparent py-1.5 pl-7 pr-2 font-mono text-[11px] outline-none"
            style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
          />
        </label>

        <button
          type="button"
          onClick={apply}
          disabled={!isDirty}
          className="rounded-sm px-3 py-1.5 text-[11px] font-medium transition-opacity disabled:opacity-40"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
        >
          Apply
        </button>
        <button
          type="button"
          onClick={reset}
          disabled={activeCount === 0}
          className="flex items-center gap-1.5 rounded-sm border px-2 py-1.5 text-[11px] transition-colors hover:bg-panel-alt disabled:opacity-40"
          style={{ borderColor: 'var(--edge-strong)' }}
        >
          <RotateCcw size={12} aria-hidden />
          Reset
        </button>
      </div>

      {open && (
        <div
          className="mt-3 grid gap-4 border-t pt-3 sm:grid-cols-2 lg:grid-cols-3"
          style={{ borderColor: 'var(--edge)' }}
        >
          <CheckGroup
            label="Risk level"
            options={RISK_LEVELS}
            selected={draft.riskLevels}
            onToggle={(v) => update({ riskLevels: toggleIn(draft.riskLevels, v) })}
          />
          <CheckGroup
            label="Power range (upper bound inclusive)"
            options={POWER_RANGES.map((r) => r.id)}
            selected={draft.powerRanges}
            onToggle={(v) =>
              update({ powerRanges: toggleIn(draft.powerRanges, v) })
            }
            renderLabel={(id) => POWER_RANGES.find((r) => r.id === id)?.label ?? String(id)}
          />
          <CheckGroup
            label="Location (meaning undocumented)"
            options={options?.locations ?? [0, 1]}
            selected={draft.locations}
            onToggle={(v) => update({ locations: toggleIn(draft.locations, v) })}
            renderLabel={(v) => locationLabel(v)}
          />
          <CheckGroup
            label="Criticality"
            options={options?.criticality ?? [0, 1]}
            selected={draft.criticality}
            onToggle={(v) => update({ criticality: toggleIn(draft.criticality, v) })}
            renderLabel={(v) => `Criticality ${v}`}
          />
          <CheckGroup
            label="Self protection"
            options={options?.selfProtection ?? [0, 1]}
            selected={draft.selfProtection}
            onToggle={(v) => update({ selfProtection: toggleIn(draft.selfProtection, v) })}
            renderLabel={(v) => (v === 1 ? 'Protected' : 'Not protected')}
          />
          <CheckGroup
            label="Air network (effectively constant)"
            options={options?.airNetwork ?? [0, 1]}
            selected={draft.airNetwork}
            onToggle={(v) => update({ airNetwork: toggleIn(draft.airNetwork, v) })}
            renderLabel={(v) => `Air network ${v}`}
          />
          <CheckGroup
            label="Client type"
            options={options?.clientTypes ?? []}
            selected={draft.clientTypes}
            onToggle={(v) => update({ clientTypes: toggleIn(draft.clientTypes, v) })}
          />
          <CheckGroup
            label="Installation type"
            options={options?.installationTypes ?? []}
            selected={draft.installationTypes}
            onToggle={(v) => update({ installationTypes: toggleIn(draft.installationTypes, v) })}
            renderLabel={(v) => installationLabel(v)}
          />

          <fieldset>
            <legend className="micro-label mb-1.5">Burned 2020</legend>
            <div className="flex gap-1">
              {[
                { label: 'All', value: undefined },
                { label: 'Burned', value: true },
                { label: 'Not burned', value: false },
              ].map((option) => {
                const active = draft.burned === option.value;
                return (
                  <button
                    key={option.label}
                    type="button"
                    onClick={() => update({ burned: option.value })}
                    aria-pressed={active}
                    className="rounded-sm border px-1.5 py-1 text-[11px] transition-colors"
                    style={{
                      borderColor: active ? 'var(--accent)' : 'var(--edge-strong)',
                      color: active ? 'var(--accent)' : 'var(--ink-dim)',
                    }}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <fieldset>
            <legend className="micro-label mb-1.5">Burning rate range</legend>
            <div className="flex items-center gap-2">
              {(['burningRateMin', 'burningRateMax'] as const).map((key) => (
                <label key={key} className="flex items-center gap-1 text-[11px]">
                  <span style={{ color: 'var(--ink-faint)' }}>
                    {key === 'burningRateMin' ? 'min' : 'max'}
                  </span>
                  <select
                    value={draft[key] ?? ''}
                    onChange={(e) =>
                      update({
                        [key]: e.target.value === '' ? undefined : Number(e.target.value),
                      })
                    }
                    className="rounded-sm border bg-transparent px-1 py-1 font-mono text-[11px]"
                    style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
                  >
                    <option value="">any</option>
                    {(options?.burningRateValues ?? [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6]).map(
                      (v) => (
                        <option key={v} value={v}>
                          {v.toFixed(1)}
                        </option>
                      ),
                    )}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      )}
    </section>
  );
}

/** Active filters shown as removable chips above the page content. */
export function ActiveFilterChips({ resultCount }: { resultCount?: number }): JSX.Element | null {
  const { filters, applyNow, reset, activeCount } = useFilters();
  if (activeCount === 0) return null;

  const chips: { key: string; label: string; clear: () => void }[] = [];
  const without = (patch: Partial<TransformerFilters>): TransformerFilters => ({
    ...filters,
    ...patch,
  });

  const addList = <T,>(
    key: keyof TransformerFilters,
    values: readonly T[] | undefined,
    render: (v: T) => string,
  ): void => {
    if (values === undefined) return;
    for (const value of values) {
      chips.push({
        key: `${String(key)}:${String(value)}`,
        label: render(value),
        clear: () => {
          const next = values.filter((v) => v !== value);
          applyNow(without({ [key]: next.length > 0 ? next : undefined }));
        },
      });
    }
  };

  addList('riskLevels', filters.riskLevels, (v) => `Risk ${v}`);
  addList('powerRanges', filters.powerRanges, (v) => POWER_RANGES.find((r) => r.id === v)?.label ?? String(v));
  addList('locations', filters.locations, (v) => locationLabel(v));
  addList('criticality', filters.criticality, (v) => `Criticality ${v}`);
  addList('selfProtection', filters.selfProtection, (v) => (v === 1 ? 'Protected' : 'Not protected'));
  addList('airNetwork', filters.airNetwork, (v) => `Air network ${v}`);
  addList('clientTypes', filters.clientTypes, (v) => String(v));
  addList('installationTypes', filters.installationTypes, (v) => installationLabel(String(v)));

  if (filters.burned !== undefined) {
    chips.push({
      key: 'burned',
      label: filters.burned ? 'Burned 2020' : 'Not burned',
      clear: () => applyNow(without({ burned: undefined })),
    });
  }
  if (filters.burningRateMin !== undefined) {
    chips.push({
      key: 'brMin',
      label: `Burning rate >= ${filters.burningRateMin}`,
      clear: () => applyNow(without({ burningRateMin: undefined })),
    });
  }
  if (filters.burningRateMax !== undefined) {
    chips.push({
      key: 'brMax',
      label: `Burning rate <= ${filters.burningRateMax}`,
      clear: () => applyNow(without({ burningRateMax: undefined })),
    });
  }
  if (filters.search !== undefined) {
    chips.push({
      key: 'search',
      label: `ID contains "${filters.search}"`,
      clear: () => applyNow(without({ search: undefined })),
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {resultCount !== undefined && (
        <span className="numeral text-[11px]" style={{ color: 'var(--ink-dim)' }}>
          {formatInt(resultCount)} matching
        </span>
      )}
      {chips.map((chip) => (
        <span
          key={chip.key}
          className="flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px]"
          style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink-dim)' }}
        >
          {chip.label}
          <button type="button" onClick={chip.clear} aria-label={`Remove filter ${chip.label}`}>
            <X size={10} aria-hidden />
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={reset}
        className="text-[10px] underline-offset-2 hover:underline"
        style={{ color: 'var(--accent)' }}
      >
        Clear all
      </button>
    </div>
  );
}
