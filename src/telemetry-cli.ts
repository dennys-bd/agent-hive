// `hive telemetry show` (#761): what telemetry stored in this home, as sent. Reads the files itself, so it works with the daemon stopped.
import { ourDaemon } from './daemon.js';
import { readManifest } from './package-manifest.js';
import { SECRET_HEADER } from './secret.js';
import { blockOf } from './telemetry-boot.js';
import { readChoice, telemetryStatus } from './telemetry-consent.js';
import { readTelemetry } from './telemetry-store.js';
import type { TelemetryInfo, TelemetryStatus } from './types.js';

const OK = 0;
const FAILED = 1;
const USAGE = 2;
const TIMEOUT_MS = 2_000;

export interface Output { out(line: string): void; err(line: string): void }
const CONSOLE: Output = { out: (line) => { console.log(line); }, err: (line) => { console.error(line); } };

const statusText = (status: TelemetryStatus): string => (status.state === 'disabled' ? `disabled (${status.reason})` : status.state);

// The running daemon's, since the environment that counts is its own and not this terminal's; undefined with none running
async function daemonStatus(home: string): Promise<TelemetryStatus | undefined> {
  const daemon = await ourDaemon(home);
  if (daemon === undefined) return undefined;
  const res = await fetch(`http://127.0.0.1:${daemon.port}/telemetry`, { headers: { [SECRET_HEADER]: daemon.secret }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  if (!res.ok) throw new Error(`the running Hive did not answer the status: HTTP ${res.status}`);
  return ((await res.json()) as TelemetryInfo).status;
}

async function show(home: string, { out, err }: Output): Promise<void> {
  const choice = readChoice(home, { error: err });
  const status = (await daemonStatus(home)) ?? telemetryStatus(blockOf(home, process.env, await readManifest(), err), choice);
  out(`status: ${statusText(status)}`);
  out(`installation id: ${choice?.installId ?? 'none'}`);
  const entries = await readTelemetry(home);
  if (entries.length === 0) out('no events stored');
  for (const { createdAt, delivery, payload } of entries) out(`${createdAt} ${delivery} ${payload}`);
}

/** Resolves with the exit code. Never changes the answer. */
export async function runTelemetry(args: readonly string[], home: string, output: Output = CONSOLE): Promise<number> {
  if (args.length !== 1 || args[0] !== 'show') {
    output.err('usage: hive telemetry show');
    return USAGE;
  }
  try {
    await show(home, output);
    return OK;
  } catch (err) {
    output.err(err instanceof Error ? err.message : String(err));
    return FAILED;
  }
}
