/**
 * columnMeta.ts
 *
 * The single source of truth for how the 16 original CSV columns are named,
 * described and displayed.
 *
 * Why this file exists:
 *  1. Display   - the UI shows the ORIGINAL header in tooltips so a reviewer can
 *                 trace any number back to the source CSV.
 *  2. CSV export - the Dataset Explorer exports with the original headers.
 *  3. Hive       - `originalHeader` is the column name a Hive external table over
 *                  the raw CSV in HDFS will use.
 *                  TODO(HADOOP): this map becomes the Hive column mapping for
 *                  `CREATE EXTERNAL TABLE transformers_2020 (...)`.
 *
 * `note` fields record the honest caveats from the verified data profile. They
 * are rendered next to the data, not hidden in code comments.
 */

export type ColumnKind = 'binary' | 'continuous' | 'discrete' | 'categorical';

export interface ColumnMeta {
  /** Internal camelCase field name used everywhere in the app. */
  readonly field: string;
  /** Exact header as it appears in Dataset_Year_2020.csv (whitespace collapsed). */
  readonly originalHeader: string;
  /** Short label for table headers and axes. */
  readonly label: string;
  /** Unit, or null when dimensionless. */
  readonly unit: string | null;
  readonly kind: ColumnKind;
  /** What the column means, in one sentence. */
  readonly description: string;
  /** Honest caveat shown in the UI wherever this column appears. */
  readonly note?: string;
  /** True when the column is deliberately excluded from the risk score. */
  readonly excludedFromRisk?: boolean;
}

export const COLUMN_META: readonly ColumnMeta[] = [
  {
    field: 'location',
    originalHeader: 'LOCATION',
    label: 'Location',
    unit: null,
    kind: 'binary',
    description: 'Binary location classification recorded in the source dataset.',
    note:
      'The meaning of 0 and 1 is not documented. Displayed as "Location 0" / ' +
      '"Location 1" and never interpreted as urban/rural or substation.',
  },
  {
    field: 'power',
    originalHeader: 'POWER',
    label: 'Power',
    unit: 'kVA',
    kind: 'continuous',
    description: 'Nameplate rating of the distribution transformer.',
    note: 'Strongly concentrated at standard ratings; very few units above 150 kVA.',
  },
  {
    field: 'selfProtection',
    originalHeader: 'SELF-PROTECTION',
    label: 'Self Protection',
    unit: null,
    kind: 'binary',
    description: 'Whether the transformer has integrated self-protection.',
    note:
      'In this dataset self-protection has the strongest observed association ' +
      'with burning (r = +0.20) - and the sign is positive, which contradicts ' +
      'the protective assumption. See Factor Analysis.',
  },
  {
    field: 'ddtAvg',
    originalHeader: 'Average earth discharge density DDT [Rays/km^2-año]',
    label: 'Avg Discharge Density',
    unit: 'Rays/km²-year',
    kind: 'continuous',
    description:
      'Average lightning (earth discharge) density in the transformer area.',
  },
  {
    field: 'ddtMax',
    originalHeader: 'Maximum ground discharge density DDT [Rays/km^2-año]',
    label: 'Max Discharge Density',
    unit: 'Rays/km²-year',
    kind: 'continuous',
    description:
      'Maximum lightning (ground discharge) density in the transformer area.',
  },
  {
    field: 'burningRate',
    originalHeader: 'Burning rate [Failures/year]',
    label: 'Burning Rate',
    unit: 'failures/year',
    kind: 'discrete',
    description: 'Historical burning (failure) rate attributed to the unit.',
    note:
      'Discrete steps of 0.2 from 0 to 1.6, and 72.7% of the fleet is exactly 0. ' +
      'Scatter plots therefore use deterministic jitter plus per-value means.',
  },
  {
    field: 'criticality',
    originalHeader: 'Criticality according to previous study for ceramics level',
    label: 'Criticality',
    unit: null,
    kind: 'binary',
    description:
      'Criticality flag from a previous study of the ceramics insulation level.',
  },
  {
    field: 'removableConnectors',
    originalHeader: 'Removable connectors',
    label: 'Removable Connectors',
    unit: null,
    kind: 'binary',
    description: 'Whether the unit uses removable connectors.',
    note: 'Excluded from the risk score by default (weight 0, configurable).',
    excludedFromRisk: true,
  },
  {
    field: 'clientType',
    originalHeader: 'Type of clients',
    label: 'Client Type',
    unit: null,
    kind: 'categorical',
    description:
      'Customer class served by the transformer (socio-economic strata plus ' +
      'commercial, industrial and official categories).',
    note: 'Heavily imbalanced: most of the fleet is STRATUM 1.',
  },
  {
    field: 'users',
    originalHeader: 'Number of users',
    label: 'Users',
    unit: 'users',
    kind: 'continuous',
    description: 'Number of end users supplied by the transformer.',
  },
  {
    field: 'eens',
    originalHeader: 'Electric power not supplied EENS [kWh]',
    label: 'EENS',
    unit: 'kWh',
    kind: 'continuous',
    description:
      'Expected Energy Not Supplied - energy the customers would lose, used as ' +
      'the consequence/impact term of the risk score.',
    note: 'Heavy right skew with large outliers; normalised on a log scale with a p99 cap.',
  },
  {
    field: 'installationType',
    originalHeader: 'Type of installation',
    label: 'Installation Type',
    unit: null,
    kind: 'categorical',
    description: 'Physical mounting/installation arrangement.',
    note: 'Raw source labels are shown unchanged, including the Spanish ones.',
  },
  {
    field: 'airNetwork',
    originalHeader: 'Air network',
    label: 'Air Network',
    unit: null,
    kind: 'binary',
    description: 'Whether the unit is fed from an overhead (air) network.',
    note:
      'Effectively constant: 99.8% of rows are 1. It carries no discriminating ' +
      'information, so it is displayed but never used in the risk score.',
    excludedFromRisk: true,
  },
  {
    field: 'circuitQueue',
    originalHeader: 'Circuit Queue',
    label: 'Circuit Queue',
    unit: null,
    kind: 'binary',
    description: 'Whether the transformer sits at the tail end of its circuit.',
    note: 'Excluded from the risk score by default (weight 0, configurable).',
    excludedFromRisk: true,
  },
  {
    field: 'kmLt',
    originalHeader: 'km of network LT:',
    label: 'km of Network LT',
    unit: 'km',
    kind: 'continuous',
    description: 'Length of the low-tension network downstream of the transformer.',
    note:
      'DATA QUALITY PROBLEM: about a third of the values exceed 1,000 (up to ' +
      '717,125 km), which is physically impossible and looks like a decimal-' +
      'separator artifact (212569 probably meant 0.212569). This is UNVERIFIED, ' +
      'so the raw value is kept, flagged as suspect, and excluded from the risk score.',
    excludedFromRisk: true,
  },
  {
    field: 'burned',
    originalHeader: 'Burned transformers 2020',
    label: 'Burned 2020',
    unit: null,
    kind: 'binary',
    description:
      'Observed outcome: whether the transformer burned during 2020. This is the ' +
      'ground truth the Analytical Risk Score is checked against - it is never an ' +
      'input to the score.',
    note: 'Only 3.96% of the fleet burned, so any classifier faces heavy class imbalance.',
  },
] as const;

/** field -> metadata, for O(1) lookup from components. */
export const COLUMN_META_BY_FIELD: Readonly<Record<string, ColumnMeta>> =
  COLUMN_META.reduce<Record<string, ColumnMeta>>((acc, meta) => {
    acc[meta.field] = meta;
    return acc;
  }, {});

export function columnLabel(field: string): string {
  return COLUMN_META_BY_FIELD[field]?.label ?? field;
}

export function originalHeader(field: string): string {
  return COLUMN_META_BY_FIELD[field]?.originalHeader ?? field;
}

/** Friendly display labels for installation types. Raw labels stay available. */
export const INSTALLATION_TYPE_LABELS: Readonly<Record<string, string>> = {
  POLE: 'Pole mounted',
  'MACRO WITHOUT ANTI-FRAUD NET': 'Macro, no anti-fraud net',
  'POLE WITH ANTI-FRAU NET': 'Pole with anti-fraud net',
  'EN H': 'H-frame',
  OTROS: 'Other (OTROS)',
  'PAD MOUNTED': 'Pad mounted',
  'TORRE METALICA': 'Metal tower',
  CABINA: 'Cabin',
};

export function installationLabel(raw: string): string {
  return INSTALLATION_TYPE_LABELS[raw] ?? raw;
}

/** Location is binary with undocumented meaning - label it neutrally. */
export function locationLabel(value: number): string {
  return `Location ${value}`;
}

export function binaryLabel(value: number): string {
  return value === 1 ? 'Yes' : 'No';
}
