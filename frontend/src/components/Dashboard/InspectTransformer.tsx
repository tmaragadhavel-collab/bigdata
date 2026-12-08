/**
 * components/Dashboard/InspectTransformer.tsx
 *
 * Look up one transformer by ID and see its scored breakdown inline - the
 * equivalent of the reference dashboard's "Inspect Post Acceleration" panel.
 *
 * Where that panel shows a live ML inference ("predicts peak viral inflection
 * within 90 minutes"), this one shows the transparent arithmetic of the index:
 * the factors that moved the score, their weights, and the fleet percentile each
 * value sits at. No prediction is claimed, because none is supported.
 */

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, SearchCode } from 'lucide-react';

import { useTransformerDetail } from '@/hooks/queries';
import { QueryState, RiskBadge, Skeleton } from '@/components/common';
import { burnedLabel, formatInt, formatNumber, formatPct } from '@/utils/formatters';

export function InspectTransformer(): JSX.Element {
  const [input, setInput] = useState('');
  const [submitted, setSubmitted] = useState<string | undefined>(undefined);
  const detail = useTransformerDetail(submitted);

  const normalise = (raw: string): string => {
    const trimmed = raw.trim().toUpperCase();
    if (trimmed === '') return '';
    // Accept "42", "TR42" or "TR-00042" - all mean the same row.
    const digits = trimmed.replace(/^TR-?/, '');
    if (/^\d+$/.test(digits)) return `TR-${digits.padStart(5, '0')}`;
    return trimmed;
  };

  return (
    <section className="panel p-4">
      <header className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <SearchCode size={16} style={{ color: 'var(--accent)' }} aria-hidden />
          Inspect Transformer
        </h2>
        <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
          Look up any unit and see the model's prediction for it.
        </p>

        <form
          className="ml-auto flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const id = normalise(input);
            setSubmitted(id === '' ? undefined : id);
          }}
        >
          <label className="sr-only" htmlFor="inspect-id">
            Transformer ID
          </label>
          <input
            id="inspect-id"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="TR-00001"
            className="w-[140px] rounded-sm border bg-transparent px-2 py-1.5 font-mono text-[11px] outline-none"
            style={{ borderColor: 'var(--edge-strong)', color: 'var(--ink)' }}
          />
          <button
            type="submit"
            className="rounded-sm px-3 py-1.5 text-[11px] font-medium"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
          >
            Inspect
          </button>
        </form>
      </header>

      {submitted === undefined ? (
        <p className="text-[11px]" style={{ color: 'var(--ink-faint)' }}>
          Enter a transformer ID to inspect it. IDs are assigned by row order
          (TR-00001 … TR-15873) because the dataset has no ID column.
        </p>
      ) : (
        <QueryState
          query={detail}
          skeleton={<Skeleton rows={4} />}
          isEmpty={(d) => d === null}
          emptyMessage={`No transformer with ID ${submitted}.`}
        >
          {(data) => {
            if (data === null) return <></>;
            const t = data.transformer;
          
            return (
              <div className="grid gap-4 lg:grid-cols-[1.1fr_1fr]">
                <div>
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="numeral text-base font-semibold">{t.id}</span>
                    <RiskBadge level={t.risk.level} score={t.risk.score} size="lg" />
                    <span
                      className="numeral rounded-sm border px-1.5 py-0.5 text-[10px]"
                      style={{
                        borderColor: t.burned === 1 ? 'var(--risk-critical)' : 'var(--edge-strong)',
                        color: t.burned === 1 ? 'var(--risk-critical)' : 'var(--ink-faint)',
                      }}
                    >
                      {burnedLabel(t.burned)}
                    </span>
                    <span className="numeral text-[10px]" style={{ color: 'var(--ink-faint)' }}>
                      rank {formatInt(data.rank)} of {formatInt(data.fleetSize)}
                    </span>
                  </div>

                  <dl className="grid grid-cols-3 gap-x-3 gap-y-2 text-[11px]">
                    {[
                      ['Power', `${formatNumber(t.power, 1)} kVA`],
                      ['Users', formatInt(t.users)],
                      ['EENS', `${formatInt(t.eens)} kWh`],
                      ['Burning rate', formatNumber(t.burningRate, 1)],
                      ['Criticality', String(t.criticality)],
                      ['Self protection', t.selfProtection === 1 ? 'Yes' : 'No'],
                      ['Max DDT', formatNumber(t.ddtMax, 2)],
                      ['Client type', t.clientType],
                      ['Installation', t.installationType],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="micro-label">{label}</dt>
                        <dd className="numeral truncate" title={value}>
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  <Link
                    to={`/transformers/${t.id}`}
                    className="mt-3 inline-flex items-center gap-1 text-[11px] underline-offset-2 hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    Full detail page <ArrowRight size={12} aria-hidden />
                  </Link>
                </div>

                <div className="space-y-3">
                  <div>
                    <p className="micro-label mb-1.5">Model prediction</p>
                    <p className="numeral text-2xl font-semibold leading-none"
                       style={{ color: 'var(--accent)' }}>
                      {formatPct(t.risk.probability * 100, 1)}
                    </p>
                    <p className="text-[10px] leading-snug" style={{ color: 'var(--ink-faint)' }}>
                      Predicted probability that this unit matches the historical
                      &quot;burned during 2020&quot; pattern. Not calibrated, and not a
                      forecast of future failure.
                    </p>
                    {t.risk.modelVersion !== null && (
                      <p className="numeral mt-1 text-[10px]" style={{ color: 'var(--ink-faint)' }}>
                        model {t.risk.modelVersion}
                        {t.risk.inTrainingSplit === true && ' · in-sample fit'}
                      </p>
                    )}
                  </div>

                  <div className="border-t pt-2" style={{ borderColor: 'var(--edge)' }}>
                    <p className="micro-label mb-1">Why this score</p>
                    <ul className="space-y-1">
                      {data.riskReasons.slice(0, 3).map((reason) => (
                        <li
                          key={reason}
                          className="text-[11px] leading-snug"
                          style={{ color: 'var(--ink-dim)' }}
                        >
                          · {reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            );
          }}
        </QueryState>
      )}
    </section>
  );
}
