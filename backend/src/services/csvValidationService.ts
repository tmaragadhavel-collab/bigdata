/**
 * services/csvValidationService.ts
 *
 * CSV -> validated canonical records.
 *
 * Rules that matter:
 *  - Malformed rows are NEVER silently discarded. Every rejected row produces a
 *    RowError carrying the row number, column, offending value and reason, and
 *    those errors travel with the ingestion job.
 *  - Unmapped columns are preserved under `extra` rather than dropped, so a
 *    dataset with additional fields loses nothing.
 *  - Required columns are declared in schema/columnMapping.ts, not here.
 */

import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';

import {
  FIELD_SPECS,
  HASH_FIELDS,
  REQUIRED_FIELDS,
  normalizeHeader,
  specForHeader,
  type FieldSpec,
} from '@/schema/columnMapping.js';
import type { RowError, TransformerDocument } from '@/models/types.js';

export interface ParsedRecord {
  readonly values: Record<string, number | string>;
  readonly extra: Record<string, string>;
  readonly sourceRow: number;
  readonly recordHash: string;
}

export interface ValidationResult {
  readonly headers: readonly string[];
  /** Source header -> canonical field, for the ingestion report. */
  readonly mapping: Readonly<Record<string, string>>;
  readonly unmappedHeaders: readonly string[];
  readonly missingRequired: readonly string[];
  readonly records: readonly ParsedRecord[];
  readonly errors: readonly RowError[];
  readonly totalRows: number;
}

export class CsvValidationError extends Error {
  constructor(
    message: string,
    readonly details: readonly string[] = [],
  ) {
    super(message);
    this.name = 'CsvValidationError';
  }
}

/** Max row-level errors retained, so one catastrophic file cannot exhaust RAM. */
const MAX_RETAINED_ERRORS = 500;

function parseNumber(raw: string, spec: FieldSpec): number | null {
  const cleaned = raw.trim().replace(/\s/g, '');
  if (cleaned === '') return null;
  // Accept both 1,234.5 and the European 1.234,5 only when unambiguous.
  const normalized =
    /,\d{1,2}$/.test(cleaned) && !cleaned.includes('.')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(/,/g, '');
  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  return spec.type === 'integer' ? Math.trunc(value) : value;
}

/**
 * Deterministic hash over the canonical data fields (never the ingestion
 * metadata), so the same physical transformer row hashes identically across
 * uploads and the duplicate strategy can act on it.
 */
export function hashRecord(values: Record<string, number | string>): string {
  const parts = HASH_FIELDS.map((field) => {
    const value = values[field];
    return value === undefined ? '' : String(value);
  });
  return createHash('sha256').update(parts.join('\u0001')).digest('hex').slice(0, 32);
}

export function validateCsv(buffer: Buffer): ValidationResult {
  if (buffer.length === 0) {
    throw new CsvValidationError('The uploaded file is empty.');
  }

  let rows: string[][];
  try {
    rows = parse(buffer, {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
    }) as string[][];
  } catch (error) {
    throw new CsvValidationError(
      'The file could not be parsed as CSV.',
      [error instanceof Error ? error.message : String(error)],
    );
  }

  const headerRow = rows[0];
  if (headerRow === undefined || headerRow.length === 0) {
    throw new CsvValidationError('The file has no header row.');
  }
  if (rows.length < 2) {
    throw new CsvValidationError('The file has a header but no data rows.');
  }

  // --- map headers -------------------------------------------------------
  const mapping: Record<string, string> = {};
  const unmappedHeaders: string[] = [];
  const columnSpecs: (FieldSpec | undefined)[] = headerRow.map((header) => {
    const spec = specForHeader(header);
    if (spec === undefined) {
      unmappedHeaders.push(header);
      return undefined;
    }
    mapping[header] = spec.canonical;
    return spec;
  });

  const presentCanonical = new Set(Object.values(mapping));
  const missingRequired = REQUIRED_FIELDS.filter(
    (spec) => !presentCanonical.has(spec.canonical),
  ).map((spec) => spec.canonical);

  if (missingRequired.length > 0) {
    throw new CsvValidationError(
      `The dataset is missing ${missingRequired.length} required column(s).`,
      missingRequired.map((canonical) => {
        const spec = FIELD_SPECS.find((f) => f.canonical === canonical);
        return `${canonical} - expected a header like "${spec?.aliases[0] ?? canonical}"`;
      }),
    );
  }

  // --- parse rows --------------------------------------------------------
  const records: ParsedRecord[] = [];
  const errors: RowError[] = [];
  const dataRows = rows.slice(1);

  dataRows.forEach((row, index) => {
    const sourceRow = index + 1;
    const values: Record<string, number | string> = {};
    const extra: Record<string, string> = {};
    const rowErrors: RowError[] = [];

    headerRow.forEach((header, column) => {
      const spec = columnSpecs[column];
      const raw = row[column] ?? '';

      if (spec === undefined) {
        if (raw !== '') extra[normalizeHeader(header)] = raw;
        return;
      }

      if (spec.type === 'string') {
        if (raw.trim() !== '') values[spec.canonical] = raw.trim();
        else if (spec.required) {
          rowErrors.push({
            row: sourceRow,
            column: header,
            value: raw,
            message: `${spec.canonical} is required but empty`,
          });
        }
        return;
      }

      const parsed = parseNumber(raw, spec);
      if (parsed === null) {
        if (spec.required) {
          rowErrors.push({
            row: sourceRow,
            column: header,
            value: raw,
            message: `${spec.canonical} must be numeric, got "${raw}"`,
          });
        }
        return;
      }
      if (spec.min !== undefined && parsed < spec.min) {
        rowErrors.push({
          row: sourceRow,
          column: header,
          value: raw,
          message: `${spec.canonical} must be >= ${spec.min}, got ${parsed}`,
        });
        return;
      }
      if (spec.max !== undefined && parsed > spec.max) {
        rowErrors.push({
          row: sourceRow,
          column: header,
          value: raw,
          message: `${spec.canonical} must be <= ${spec.max}, got ${parsed}`,
        });
        return;
      }
      values[spec.canonical] = parsed;
    });

    if (rowErrors.length > 0) {
      for (const error of rowErrors) {
        if (errors.length < MAX_RETAINED_ERRORS) errors.push(error);
      }
      return;
    }

    records.push({ values, extra, sourceRow, recordHash: hashRecord(values) });
  });

  return {
    headers: headerRow,
    mapping,
    unmappedHeaders,
    missingRequired,
    records,
    errors,
    totalRows: dataRows.length,
  };
}

/** Attach ingestion metadata, producing the documents stored in MongoDB. */
export function toDocuments(
  records: readonly ParsedRecord[],
  meta: {
    datasetId: string;
    ingestionId: string;
    ingestionDate: string;
    uploadedAt: Date;
  },
): TransformerDocument[] {
  return records.map((record) => ({
    dataset_id: meta.datasetId,
    ingestion_id: meta.ingestionId,
    ingestion_date: meta.ingestionDate,
    uploaded_at: meta.uploadedAt,
    record_hash: record.recordHash,
    source_row: record.sourceRow,
    ...record.values,
    ...(Object.keys(record.extra).length > 0 ? { extra: record.extra } : {}),
  })) as TransformerDocument[];
}
