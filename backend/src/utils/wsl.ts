/**
 * utils/wsl.ts
 *
 * The Windows -> WSL bridge.
 *
 * WHY THIS EXISTS (measured, not assumed):
 *   The NameNode RPC endpoint is bound to 127.0.0.1:9000 *inside WSL*. From
 *   Windows that address is a different loopback, so no Windows process can
 *   speak HDFS RPC to it. Hadoop and Spark commands therefore run inside WSL
 *   and this module is the only place that knows it.
 *
 * Commands are passed as an ARGUMENT ARRAY to wsl.exe, never as a shell string,
 * so a dataset name or path can never be interpreted as shell syntax.
 */

import { spawn } from 'node:child_process';

import { ENV } from '@/config/env.js';
import { log } from '@/utils/logger.js';

export interface WslResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface RunOptions {
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string>>;
  readonly ingestionId?: string;
  /** Called for each stdout/stderr line, for live job logs. */
  readonly onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
}

/**
 * Run a bash script inside WSL.
 *
 * The script is delivered on STDIN rather than as `bash -c "<string>"`. Windows
 * argument quoting through wsl.exe is lossy (and the inherited Windows PATH
 * contains parentheses, which breaks naive `export PATH=$PATH:...` lines), so
 * stdin is the only reliably safe channel.
 */
/**
 * Windows environment variables that hold WINDOWS paths and would be
 * catastrophic if WSL inherited them.
 *
 * This is not hypothetical. With JAVA_HOME inherited, spark-submit fails with:
 *
 *   spark-class: line 71: C:\Program Files\...\jdk-17/bin/java: No such file or directory
 *
 * because spark-class prefers $JAVA_HOME/bin/java over the java on PATH, and a
 * Windows path cannot be executed inside Linux. Scrubbing them here fixes every
 * call site at once; the Spark job then exports the Linux values it needs.
 */
const WINDOWS_ONLY_VARS = [
  'JAVA_HOME',
  'HADOOP_HOME',
  'HADOOP_CONF_DIR',
  'SPARK_HOME',
  'PYSPARK_PYTHON',
  'PYSPARK_DRIVER_PYTHON',
  'PYTHONPATH',
  'PYTHONHOME',
  'CLASSPATH',
  // Controls which Windows vars WSL imports at all - clear it so nothing new leaks.
  'WSLENV',
] as const;

function wslSafeEnv(extra?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of WINDOWS_ONLY_VARS) delete env[key];
  return { ...env, ...extra };
}

export function runInWsl(script: string, options: RunOptions = {}): Promise<WslResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;

  // `bash -s` reads the program from stdin. `-l` is deliberately NOT used:
  // a login shell re-imports the Windows PATH and slows every call down.
  const args = ['-d', ENV.WSL_DISTRO, '--', 'bash', '-s'];

  return new Promise<WslResult>((resolvePromise) => {
    const child = spawn('wsl.exe', args, {
      windowsHide: true,
      env: wslSafeEnv(options.env),
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    const pump = (chunk: Buffer, stream: 'stdout' | 'stderr'): void => {
      const text = chunk.toString('utf8');
      if (stream === 'stdout') stdout += text;
      else stderr += text;
      if (options.onLine !== undefined) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim() !== '') options.onLine(line, stream);
        }
      }
    };

    child.stdout.on('data', (c: Buffer) => pump(c, 'stdout'));
    child.stderr.on('data', (c: Buffer) => pump(c, 'stderr'));

    const settle = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr, timedOut });
    };

    child.on('error', (error) => {
      stderr += `\nwsl.exe spawn failed: ${error.message}`;
      settle(-1);
    });
    child.on('close', (code) => settle(code ?? -1));

    child.stdin.write(script);
    child.stdin.end();
  });
}

/** Shell-quote a value for safe interpolation into a generated bash script. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** True when WSL responds at all. Used by the health check. */
export async function wslAvailable(): Promise<boolean> {
  const result = await runInWsl('echo ok', { timeoutMs: 20_000 });
  return result.code === 0 && result.stdout.trim().endsWith('ok');
}

/** Run an HDFS CLI command inside WSL and return stdout. */
export async function hdfs(args: readonly string[], options: RunOptions = {}): Promise<WslResult> {
  const quoted = args.map(shQuote).join(' ');
  const script = `exec ${shQuote(`${ENV.HADOOP_HOME}/bin/hdfs`)} ${quoted}`;
  const result = await runInWsl(script, { timeoutMs: 90_000, ...options });
  if (result.code !== 0) {
    log.warn('HDFS', `hdfs ${args.join(' ')} exited ${result.code}: ${result.stderr.trim()}`,
      options.ingestionId);
  }
  return result;
}
