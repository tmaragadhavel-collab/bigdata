/**
 * schema/columnMapping.ts
 *
 * The configurable schema validation layer.
 *
 * A future upload will not necessarily have the exact 16 columns of
 * Dataset_Year_2020.csv, so nothing here assumes them. Each field declares the
 * header aliases it accepts, its type, whether it is required, and the
 * canonical snake_case name it maps to. Adding support for a differently-named
 * export is an entry in `aliases` - no code change anywhere else.
 *
 * Header matching is tolerant by design: whitespace is collapsed, a trailing
 * colon dropped, case ignored, and accents folded, because the real file has
 * headers like `km of network LT:` (trailing colon), `Burning rate  [Failures/year]`
 * (double space) and `...DDT [Rays/km^2-año]` (accented, often mojibaked).
 */

export type FieldType = 'string' | 'number' | 'integer';

export interface FieldSpec {
  /** Canonical snake_case name stored in MongoDB and Parquet. */
  readonly canonical: string;
  /** camelCase name the existing dashboard already uses. */
  readonly dashboardField: string;
  readonly type: FieldType;
  readonly required: boolean;
  /** Accepted source headers (matched after normalisation). */
  readonly aliases: readonly string[];
  /** Inclusive validation bounds, when the domain has them. */
  readonly min?: number;
  readonly max?: number;
  readonly description: string;
}

/** Collapse whitespace, drop a trailing colon, fold accents, lowercase. */
export function normalizeHeader(raw: string): string {
  return raw
    .replace(/﻿/g, '')
    .normalize('NFD')
    // Strip combining accents so "año" and a mojibaked "a�o" both reduce.
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/:+$/, '')
    .trim()
    .toLowerCase();
}

export const FIELD_SPECS: readonly FieldSpec[] = [
  {
    canonical: 'location',
    dashboardField: 'location',
    type: 'integer',
    required: true,
    aliases: ['location'],
    min: 0,
    description: 'Binary location classification. Meaning undocumented in the source.',
  },
  {
    canonical: 'power',
    dashboardField: 'power',
    type: 'number',
    required: true,
    aliases: ['power', 'power kva', 'power (kva)'],
    min: 0,
    description: 'Nameplate rating in kVA.',
  },
  {
    canonical: 'self_protection',
    dashboardField: 'selfProtection',
    type: 'integer',
    required: true,
    aliases: ['self-protection', 'self protection', 'selfprotection'],
    min: 0,
    max: 1,
    description: 'Whether the transformer has integrated self-protection.',
  },
  {
    canonical: 'average_discharge_density',
    dashboardField: 'ddtAvg',
    type: 'number',
    required: false,
    aliases: [
      'average earth discharge density ddt [rays/km^2-ano]',
      'average earth discharge density ddt',
      'average discharge density',
      'ddt avg',
    ],
    min: 0,
    description: 'Average lightning discharge density, Rays/km2-year.',
  },
  {
    canonical: 'maximum_discharge_density',
    dashboardField: 'ddtMax',
    type: 'number',
    required: false,
    aliases: [
      'maximum ground discharge density ddt [rays/km^2-ano]',
      'maximum ground discharge density ddt',
      'maximum discharge density',
      'ddt max',
    ],
    min: 0,
    description: 'Maximum lightning discharge density, Rays/km2-year.',
  },
  {
    canonical: 'burning_rate',
    dashboardField: 'burningRate',
    type: 'number',
    required: true,
    aliases: ['burning rate [failures/year]', 'burning rate', 'burningrate'],
    min: 0,
    description: 'Historical burning (failure) rate, failures/year.',
  },
  {
    canonical: 'criticality',
    dashboardField: 'criticality',
    type: 'integer',
    required: false,
    aliases: [
      'criticality according to previous study for ceramics level',
      'criticality',
    ],
    min: 0,
    description: 'Criticality flag from the previous ceramics-level study.',
  },
  {
    canonical: 'removable_connectors',
    dashboardField: 'removableConnectors',
    type: 'integer',
    required: false,
    aliases: ['removable connectors', 'removable connector'],
    min: 0,
    max: 1,
    description: 'Whether the unit uses removable connectors.',
  },
  {
    canonical: 'client_type',
    dashboardField: 'clientType',
    type: 'string',
    required: false,
    aliases: ['type of clients', 'client type', 'clients'],
    description: 'Customer class served by the transformer.',
  },
  {
    canonical: 'users',
    dashboardField: 'users',
    type: 'integer',
    required: true,
    aliases: ['number of users', 'users'],
    min: 0,
    description: 'Number of end users supplied.',
  },
  {
    canonical: 'eens',
    dashboardField: 'eens',
    type: 'number',
    required: true,
    aliases: [
      'electric power not supplied eens [kwh]',
      'electric power not supplied eens',
      'eens',
      'eens [kwh]',
    ],
    min: 0,
    description: 'Expected Energy Not Supplied, kWh.',
  },
  {
    canonical: 'installation_type',
    dashboardField: 'installationType',
    type: 'string',
    required: false,
    aliases: ['type of installation', 'installation type', 'installation'],
    description: 'Physical mounting arrangement.',
  },
  {
    canonical: 'air_network',
    dashboardField: 'airNetwork',
    type: 'integer',
    required: false,
    aliases: ['air network', 'airnetwork'],
    min: 0,
    max: 1,
    description: 'Overhead (air) network flag. Near-constant in the 2020 dataset.',
  },
  {
    canonical: 'circuit_queue',
    dashboardField: 'circuitQueue',
    type: 'integer',
    required: false,
    aliases: ['circuit queue', 'circuitqueue'],
    min: 0,
    max: 1,
    description: 'Whether the transformer sits at the tail of its circuit.',
  },
  {
    canonical: 'network_length_km',
    dashboardField: 'kmLt',
    type: 'number',
    required: false,
    aliases: ['km of network lt', 'km of network', 'network length km', 'km lt'],
    min: 0,
    description:
      'Low-tension network length, km. Known data-quality issue: values above ' +
      '1000 are almost certainly a decimal-separator artifact.',
  },
  {
    canonical: 'burned_transformers_2020',
    dashboardField: 'burned',
    type: 'integer',
    required: false,
    aliases: [
      'burned transformers 2020',
      'burned transformers',
      'burned',
      'burned 2020',
    ],
    min: 0,
    max: 1,
    description: 'Observed outcome: whether the transformer burned. Ground truth.',
  },
];

/** Lookup from any accepted (normalised) header to its field spec. */
const ALIAS_INDEX: ReadonlyMap<string, FieldSpec> = (() => {
  const map = new Map<string, FieldSpec>();
  for (const spec of FIELD_SPECS) {
    for (const alias of spec.aliases) map.set(normalizeHeader(alias), spec);
    map.set(normalizeHeader(spec.canonical.replace(/_/g, ' ')), spec);
  }
  return map;
})();

export function specForHeader(header: string): FieldSpec | undefined {
  return ALIAS_INDEX.get(normalizeHeader(header));
}

export const REQUIRED_FIELDS: readonly FieldSpec[] = FIELD_SPECS.filter((f) => f.required);

/** Fields used to compute the deterministic duplicate hash. */
export const HASH_FIELDS: readonly string[] = FIELD_SPECS.map((f) => f.canonical);

/** Canonical -> dashboard field name, used by the analytics layer. */
export const CANONICAL_TO_DASHBOARD: Readonly<Record<string, string>> =
  Object.fromEntries(FIELD_SPECS.map((f) => [f.canonical, f.dashboardField]));
