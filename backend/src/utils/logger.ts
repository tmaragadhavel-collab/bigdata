/**
 * utils/logger.ts
 *
 * Structured, stage-tagged logging. Every ingestion line carries its stage and
 * the ingestion id, so one upload can be followed end to end through the log:
 *
 *   [UPLOAD]   [ing_a1b2] Dataset received: transformer.csv (1.1 MB)
 *   [MONGODB]  [ing_a1b2] 15873 records inserted
 *   [SPARK]    [ing_a1b2] spark-submit started
 *   [HDFS]     [ing_a1b2] Completed: hdfs://localhost:9000/.../ingestion_date=2026-10-06
 */

export type LogStage =
  | 'SERVER'
  | 'UPLOAD'
  | 'VALIDATION'
  | 'MONGODB'
  | 'STAGING'
  | 'SPARK'
  | 'HDFS'
  | 'ANALYTICS'
  | 'INGESTION'
  | 'WSL';

export type LogLevel = 'info' | 'warn' | 'error';

/** Ring buffer of recent lines, exposed via GET /api/ingestions/:id/logs. */
const MAX_BUFFERED = 2000;
const buffer: LogLine[] = [];

export interface LogLine {
  readonly ts: string;
  readonly stage: LogStage;
  readonly level: LogLevel;
  readonly message: string;
  readonly ingestionId?: string;
}

function emit(line: LogLine): void {
  buffer.push(line);
  if (buffer.length > MAX_BUFFERED) buffer.shift();

  const tag = `[${line.stage}]`.padEnd(12);
  const id = line.ingestionId === undefined ? '' : `[${line.ingestionId}] `;
  const text = `${line.ts} ${tag} ${id}${line.message}`;

  if (line.level === 'error') console.error(text);
  else if (line.level === 'warn') console.warn(text);
  else console.log(text);
}

function make(level: LogLevel) {
  return (stage: LogStage, message: string, ingestionId?: string): void => {
    emit({
      ts: new Date().toISOString(),
      stage,
      level,
      message,
      ...(ingestionId === undefined ? {} : { ingestionId }),
    });
  };
}

export const log = {
  info: make('info'),
  warn: make('warn'),
  error: make('error'),
  /** Recent lines, optionally narrowed to one ingestion. */
  recent(ingestionId?: string, limit = 200): readonly LogLine[] {
    const lines =
      ingestionId === undefined
        ? buffer
        : buffer.filter((l) => l.ingestionId === ingestionId);
    return lines.slice(-limit);
  },
};
