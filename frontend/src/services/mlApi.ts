/**
 * services/mlApi.ts
 *
 * Client for the ML training/inference endpoints. Mirrors ingestionApi.ts:
 * it only shapes HTTP calls, so the UI never learns that Spark, HDFS or a
 * joblib artifact exist.
 */

import { ApiError, backendBaseUrl } from '@/services/ingestionApi';

export type TrainingStage =
  | 'NONE'
  | 'QUEUED'
  | 'CHECKING_DEPENDENCIES'
  | 'READING_HDFS'
  | 'TRAINING'
  | 'EVALUATING'
  | 'SAVING'
  | 'COMPLETED'
  | 'FAILED';

export const STAGE_LABELS: Readonly<Record<TrainingStage, string>> = {
  NONE: 'No training run yet',
  QUEUED: 'Queued',
  CHECKING_DEPENDENCIES: 'Checking dependencies',
  READING_HDFS: 'Reading dataset from HDFS',
  TRAINING: 'Training models',
  EVALUATING: 'Evaluating on held-out data',
  SAVING: 'Saving artifacts',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
};

export interface MlReadiness {
  readonly hdfs: { ok: boolean; detail: string; source: string };
  readonly spark: { ok: boolean; detail: string };
  readonly python: { ok: boolean; detail: string };
  readonly modelsDir: string;
  readonly hasModel: boolean;
  readonly training: boolean;
}

export interface TrainingJobView {
  readonly jobId?: string;
  readonly stage: TrainingStage;
  readonly progress?: number;
  readonly running?: boolean;
  readonly createdAt?: string;
  readonly completedAt?: string | null;
  readonly durationMs?: number | null;
  readonly version?: string | null;
  readonly selectedModel?: string | null;
  readonly rowsUsed?: number | null;
  readonly positives?: number | null;
  readonly testRocAuc?: number | null;
  readonly testPrAuc?: number | null;
  readonly error?: string | null;
  readonly logLines?: string[];
  readonly message?: string;
}

export interface ConfusionMatrix {
  readonly true_negative: number;
  readonly false_positive: number;
  readonly false_negative: number;
  readonly true_positive: number;
}

export interface ClassMetrics {
  readonly support: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
}

export interface ModelMetrics {
  readonly roc_auc: number | null;
  readonly pr_auc: number | null;
  readonly pr_auc_baseline: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly n: number;
  readonly positives: number;
  readonly negatives: number;
  readonly prevalence: number;
  readonly threshold: number;
  readonly cv_pr_auc?: number;
  readonly interpretation?: string;
  readonly confusion_matrix: ConfusionMatrix;
  readonly per_class: { readonly burned: ClassMetrics; readonly not_burned: ClassMetrics };
  readonly baselines: {
    readonly always_predict_not_burned: {
      accuracy: number;
      recall_on_burned: number;
      note: string;
    };
    readonly random_guess_roc_auc: number;
  };
  readonly best_params?: Record<string, string>;
}

export interface FeatureImportance {
  readonly feature: string;
  readonly value: number;
  readonly kind: string;
}

export interface MetricsDocument {
  readonly version: string;
  readonly metrics: {
    readonly selected_model: string;
    readonly selection_metric: string;
    readonly selection_score: number;
    readonly models: Record<
      string,
      { role: string; metrics: ModelMetrics; feature_importance: FeatureImportance[] | null }
    >;
    readonly analytical_score_reference?: { note: string };
  } | null;
  readonly metadata: {
    readonly version: string;
    readonly model_type: string;
    readonly created_at: string;
    readonly duration_seconds: number;
    readonly hdfs_source: string;
    readonly partitions: string[];
    readonly rows_in_source: number;
    readonly rows_used: number;
    readonly target_column: string;
    readonly label_distribution: { burned: number; not_burned: number; positive_rate: number };
    readonly feature_columns: string[];
    readonly excluded_rows: Record<string, number>;
    readonly data_validation_warnings: string[];
    readonly split: Record<string, unknown>;
    readonly preprocessing: Record<string, string>;
    readonly dependencies: Record<string, string>;
    readonly limitations: string[];
  } | null;
  readonly featureSchema: {
    readonly target: string;
    readonly features: { name: string; kind: string; reason: string }[];
    readonly excluded: { name: string; reason: string }[];
  } | null;
}

export interface ModelSummary {
  readonly version: string;
  readonly selected: boolean;
  readonly modelType: string | null;
  readonly createdAt: string | null;
  readonly rowsUsed: number | null;
  readonly positives: number | null;
  readonly rocAuc: number | null;
  readonly prAuc: number | null;
  readonly hdfsSource: string | null;
  readonly sizeBytes: number | null;
}

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  hint?: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${backendBaseUrl()}/api${path}`, init);
  } catch (error) {
    throw new ApiError(
      `Cannot reach the backend at ${backendBaseUrl()}. Is it running? (cd backend && npm run dev)`,
      [error instanceof Error ? error.message : String(error)],
    );
  }

  let body: Envelope<T>;
  try {
    body = (await response.json()) as Envelope<T>;
  } catch {
    throw new ApiError(`Backend returned a non-JSON response (HTTP ${response.status}).`, [], response.status);
  }

  if (!response.ok || body.success === false) {
    throw new ApiError(
      body.error ?? `HTTP ${response.status}`,
      body.hint === undefined ? [] : [body.hint],
      response.status,
    );
  }
  return body.data as T;
}

export function fetchMlReadiness(): Promise<MlReadiness> {
  return request<MlReadiness>('/ml/readiness');
}

export function startTraining(options: { includeKmLt?: boolean } = {}): Promise<TrainingJobView> {
  return request<TrainingJobView>('/ml/train', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
}

export function fetchTrainingStatus(jobId?: string): Promise<TrainingJobView> {
  const query = jobId === undefined ? '' : `?jobId=${encodeURIComponent(jobId)}`;
  return request<TrainingJobView>(`/ml/status${query}`);
}

export function fetchMlMetrics(version?: string): Promise<MetricsDocument> {
  const query = version === undefined ? '' : `?version=${encodeURIComponent(version)}`;
  return request<MetricsDocument>(`/ml/metrics${query}`);
}

export function fetchMlModels(): Promise<{ selected: string | null; models: ModelSummary[] }> {
  return request<{ selected: string | null; models: ModelSummary[] }>('/ml/models');
}

export interface PredictionContribution {
  readonly feature: string;
  readonly value: number | string | null;
  readonly baseline: number | string;
  /** Change in predicted probability versus the fleet-typical value. */
  readonly delta: number;
}

export interface PredictionResult {
  readonly model_version: string;
  readonly threshold: number;
  readonly count: number;
  readonly predictions: {
    index: number;
    probability_burned: number;
    predicted_class: number;
    predicted_label: string;
    contributions?: PredictionContribution[];
  }[];
  readonly input_notes: { record_index: number; missing: string[]; invalid: string[] }[];
  readonly disclaimer: string;
}

export function predict(
  records: Record<string, unknown>[],
  threshold?: number,
  explain?: boolean,
): Promise<PredictionResult> {
  return request<PredictionResult>('/ml/predict', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      records,
      ...(threshold === undefined ? {} : { threshold }),
      ...(explain === undefined ? {} : { explain }),
    }),
  });
}
