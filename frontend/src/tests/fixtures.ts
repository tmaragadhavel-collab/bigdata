/**
 * Test fixtures.
 *
 * SYNTHETIC rows built to exercise edge cases. They are never shipped and never
 * shown in the UI - the dashboard reads only the scored dataset from HDFS.
 *
 * Since the formula-based scorer was removed, these fixtures attach a risk
 * assessment DIRECTLY, exactly as the backend does from the model's output.
 * Nothing here recomputes a score, because the app no longer can.
 */

import type { RiskLevel, Transformer, TransformerRecord } from '@/types/transformer';
import { riskLevelFromScore } from '@/utils/riskConfig';

let counter = 0;

/** A row with neutral defaults; override only what a test cares about. */
export function makeRecord(overrides: Partial<TransformerRecord> = {}): TransformerRecord {
  counter += 1;
  const rowIndex = overrides.rowIndex ?? counter;
  return {
    id: overrides.id ?? `TR-${String(rowIndex).padStart(5, '0')}`,
    rowIndex,
    location: 0,
    power: 15, // real fleet median
    selfProtection: 0,
    ddtAvg: 1,
    ddtMax: 5.2, // real fleet median
    burningRate: 0,
    criticality: 0,
    removableConnectors: 0,
    clientType: 'STRATUM 1',
    users: 13, // real fleet median
    eens: 400, // approx real fleet median
    installationType: 'POLE',
    airNetwork: 1,
    circuitQueue: 0,
    kmLt: 0.5,
    burned: 0,
    kmLtSuspect: false,
    isDuplicate: false,
    ...overrides,
  };
}

/** Attach a model-style risk assessment, mirroring what the backend sends. */
export function withRisk(
  record: TransformerRecord,
  score: number,
  options: { inTrainingSplit?: boolean | null; level?: RiskLevel; impact?: number } = {},
): Transformer {
  return {
    ...record,
    risk: {
      score,
      level: options.level ?? riskLevelFromScore(score),
      probability: score / 100,
      // Deterministic, spread across 0-1 so risk-matrix tests have both axes.
      impact: options.impact ?? ((score * 7) % 101) / 100,
      modelVersion: 'test-model',
      inTrainingSplit: options.inTrainingSplit ?? false,
      contributions: [],
    },
  };
}

/**
 * A spread of rows wide enough for bucketing and correlations to be
 * meaningful. Mirrors the real data's shape: most burning rates are 0, a few
 * units are large, and roughly 4% are burned. Scores are assigned
 * deterministically so tests are reproducible.
 */
export function makeFleetRecords(n = 200): TransformerRecord[] {
  const records: TransformerRecord[] = [];
  for (let i = 0; i < n; i += 1) {
    const burningSteps = [0, 0, 0, 0, 0, 0, 0, 0.2, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 1.4, 1.6];
    records.push(
      makeRecord({
        id: `TR-${String(i + 1).padStart(5, '0')}`,
        rowIndex: i,
        location: i % 6 === 0 ? 1 : 0,
        power: [5, 10, 15, 25, 37.5, 50, 75, 112.5, 150, 2000][i % 10] ?? 15,
        selfProtection: i % 10 === 0 ? 1 : 0,
        ddtAvg: (i % 68) / 10,
        ddtMax: (i % 176) / 10,
        burningRate: burningSteps[i % burningSteps.length] ?? 0,
        criticality: i % 5 === 0 ? 1 : 0,
        removableConnectors: i % 2,
        clientType: i % 12 === 0 ? 'COMMERCIAL' : 'STRATUM 1',
        users: 1 + (i % 357),
        eens: 81 + (i % 97) * 550,
        installationType: i % 9 === 0 ? 'EN H' : 'POLE',
        airNetwork: 1,
        circuitQueue: i % 2,
        kmLt: i % 15 === 0 ? 212569 : (i % 100) / 100,
        burned: i % 25 === 0 ? 1 : 0,
        kmLtSuspect: i % 15 === 0,
        isDuplicate: false,
      }),
    );
  }
  return records;
}

/**
 * Score a fixture fleet. The spread is deliberate and deterministic: it fills
 * all four bands so distribution and bucketing tests have something to assert
 * against. It is NOT a model and makes no claim to be one.
 */
export function scoreAll(records: readonly TransformerRecord[]): Transformer[] {
  return records.map((record, index) => withRisk(record, (index * 37) % 101));
}
