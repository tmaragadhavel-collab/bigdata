/**
 * components/Risk/ModelExplanation.tsx
 *
 * Why the model scored THIS transformer the way it did.
 *
 * This replaced the old formula's likelihood/impact contribution bars. Those
 * bars were arithmetic on hand-chosen weights; this asks the actual model.
 *
 * Method (occlusion): each feature's value is swapped for the fleet baseline
 * and the row is re-scored. The drop in predicted probability is that
 * feature's contribution for this row.
 *
 * What it is not: these are not Shapley values. Interactions are attributed to
 * whichever feature was occluded, so the bars do not sum exactly to the
 * prediction. The panel says so rather than implying an exact decomposition.
 */

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

import { predict, type PredictionContribution } from '@/services/mlApi';
import type { Transformer } from '@/types/transformer';
import { columnLabel } from '@/data/columnMeta';
import { severityColor, type ThemeMode } from '@/utils/chartTheme';
import { formatNumber, formatPct } from '@/utils/formatters';

/** Dashboard field name -> the model's snake_case feature name. */
const TO_MODEL_FIELD: Readonly<Record<string, string>> = {
  location: 'location',
  power: 'power',
  selfProtection: 'self_protection',
  ddtAvg: 'average_discharge_density',
  ddtMax: 'maximum_discharge_density',
  burningRate: 'burning_rate',
  criticality: 'criticality',
  removableConnectors: 'removable_connectors',
  clientType: 'client_type',
  users: 'users',
  eens: 'eens',
  installationType: 'installation_type',
  circuitQueue: 'circuit_queue',
};

const FROM_MODEL_FIELD: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(TO_MODEL_FIELD).map(([k, v]) => [v, k]),
);

function toModelRecord(t: Transformer): Record<string, unknown> {
  return {
    location: t.location,
    power: t.power,
    self_protection: t.selfProtection,
    average_discharge_density: t.ddtAvg,
    maximum_discharge_density: t.ddtMax,
    burning_rate: t.burningRate,
    criticality: t.criticality,
    removable_connectors: t.removableConnectors,
    client_type: t.clientType,
    users: t.users,
    eens: t.eens,
    installation_type: t.installationType,
    circuit_queue: t.circuitQueue,
  };
}

function label(modelField: string): string {
  const dashboardField = FROM_MODEL_FIELD[modelField];
  return dashboardField === undefined ? modelField : columnLabel(dashboardField);
}

function describe(value: number | string | null): string {
  if (value === null) return '-';
  if (typeof value === 'string') return value;
  return formatNumber(value, Number.isInteger(value) ? 0 : 2);
}

export function ModelExplanation({
  transformer,
  mode,
}: {
  transformer: Transformer;
  mode: ThemeMode;
}): JSX.Element {
  const [items, setItems] = useState<PredictionContribution[] | null>(null);
  const [probability, setProbability] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    void predict([toModelRecord(transformer)], undefined, true)
      .then((result) => {
        if (cancelled) return;
        const first = result.predictions[0];
        setItems(first?.contributions ?? []);
        setProbability(first?.probability_burned ?? null);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [transformer]);

  if (loading) {
    return (
      <p className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--ink-faint)' }}>
        <Loader2 size={13} className="animate-spin" aria-hidden />
        Asking the model why…
      </p>
    );
  }

  if (error !== null) {
    return (
      <p className="text-[11px]" style={{ color: 'var(--risk-critical)' }}>
        Could not get an explanation from the model: {error}
      </p>
    );
  }

  if (items === null || items.length === 0) {
    return (
      <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
        No explanation available. This needs a trained model and a scored dataset.
      </p>
    );
  }

  const strongest = Math.max(...items.map((i) => Math.abs(i.delta)), 1e-9);
  const raises = severityColor('CRITICAL', mode);
  const lowers = severityColor('LOW', mode);

  return (
    <div className="space-y-3">
      {probability !== null && (
        <p className="numeral text-[11px]">
          Model probability{' '}
          <span style={{ color: 'var(--accent)' }}>{formatPct(probability * 100, 1)}</span>
        </p>
      )}

      <ul className="space-y-2">
        {items.slice(0, 10).map((item) => {
          const positive = item.delta >= 0;
          const width = (Math.abs(item.delta) / strongest) * 50; // half-width each side
          return (
            <li key={item.feature}>
              <div className="flex items-baseline justify-between gap-2 text-[11px]">
                <span className="truncate">
                  {label(item.feature)}
                  <span className="numeral ml-1.5" style={{ color: 'var(--ink-faint)' }}>
                    {describe(item.value)}
                  </span>
                </span>
                <span
                  className="numeral shrink-0"
                  style={{ color: positive ? raises : lowers }}
                >
                  {positive ? '+' : ''}
                  {(item.delta * 100).toFixed(1)} pts
                </span>
              </div>

              {/* Diverging bar from a centre line: right raises risk, left lowers it. */}
              <div
                className="relative mt-1 h-2 w-full overflow-hidden rounded-sm"
                style={{ backgroundColor: 'var(--panel-alt)' }}
                role="img"
                aria-label={`${label(item.feature)} ${
                  positive ? 'raises' : 'lowers'
                } the predicted probability by ${Math.abs(item.delta * 100).toFixed(1)} points`}
              >
                <span
                  className="absolute inset-y-0"
                  style={{ left: '50%', width: 1, backgroundColor: 'var(--edge-strong)' }}
                  aria-hidden
                />
                <span
                  className="absolute inset-y-0 rounded-sm"
                  style={{
                    [positive ? 'left' : 'right']: '50%',
                    width: `${width}%`,
                    backgroundColor: positive ? raises : lowers,
                  }}
                  aria-hidden
                />
              </div>

              <p className="text-[9px]" style={{ color: 'var(--ink-faint)' }}>
                vs fleet typical {describe(item.baseline)}
              </p>
            </li>
          );
        })}
      </ul>

      <p className="text-[10px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
        Each bar is the change in predicted probability when that value is replaced by the
        fleet-typical one, measured on the real model. Interactions are attributed to whichever
        feature is swapped, so the bars do not sum exactly to the prediction.
      </p>
    </div>
  );
}
