/**
 * utils/fields.ts
 *
 * Typed accessor for the numeric columns of a transformer record.
 *
 * This is all that survives of the old riskCalculator: the formula-based
 * Analytical Risk Score was removed when risk became the trained model's
 * predicted probability, but the charts, bucketing and correlation code still
 * need to read a column by name.
 */

import type { TransformerRecord } from '@/types/transformer';

/** Numeric field accessor. Returns 0 for a missing or non-numeric cell. */
export function numericField(record: TransformerRecord, field: string): number {
  switch (field) {
    case 'location':
      return record.location;
    case 'power':
      return record.power;
    case 'selfProtection':
      return record.selfProtection;
    case 'ddtAvg':
      return record.ddtAvg;
    case 'ddtMax':
      return record.ddtMax;
    case 'burningRate':
      return record.burningRate;
    case 'criticality':
      return record.criticality;
    case 'removableConnectors':
      return record.removableConnectors;
    case 'users':
      return record.users;
    case 'eens':
      return record.eens;
    case 'airNetwork':
      return record.airNetwork;
    case 'circuitQueue':
      return record.circuitQueue;
    case 'kmLt':
      return record.kmLt;
    case 'burned':
      return record.burned;
    default:
      return 0;
  }
}
