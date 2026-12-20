// Telemetry as a daemon boots it (#761): this build's key, this process's environment, this home's files.
import { existsSync } from 'node:fs';
import { arch, release } from 'node:os';
import { join } from 'node:path';
import { MARKER_FILE } from './benchmark/run-home.js';
import type { Logger } from './log.js';
import { type Manifest, readManifest } from './package-manifest.js';
import { createTelemetry, type Telemetry } from './telemetry.js';
import { telemetryBlock } from './telemetry-consent.js';
import { hasTelemetryStore, openTelemetryStore } from './telemetry-store.js';
import type { TelemetryBlock } from './types.js';

const NO_MANIFEST: Manifest = { version: '' };

/** What blocks telemetry in `home` under `env`, before its history is opened. The marker's presence is enough: a broken one is a run's too. */
export const blockOf = (home: string, env: NodeJS.ProcessEnv, manifest: Manifest, warn: (message: string) => void): TelemetryBlock | undefined =>
  telemetryBlock({ env, key: manifest.telemetryKey, isBenchmarkRun: existsSync(join(home, MARKER_FILE)), warn });

/** Never rejects: telemetry is no reason for a Hive not to start. */
export async function bootTelemetry(home: string, log: Logger, env: NodeJS.ProcessEnv = process.env, read: () => Promise<Manifest> = readManifest): Promise<Telemetry> {
  const manifest = await read().catch((err: Error) => {
    log.error(`telemetry: package.json not read, nothing is sent: ${err.message}`);
    return NO_MANIFEST;
  });
  const block = blockOf(home, env, manifest, (message) => {
    log.warn(message);
    console.error(message); // a warning reaches only the file, and whoever set the variable is at the terminal
  });
  // A blocked daemon records nothing: it opens a history there is, to show and delete it, and never creates one
  const store = block === undefined || hasTelemetryStore(home) ? await openTelemetryStore(home, log) : undefined;
  return createTelemetry({
    home, log, store, block: block ?? (store === undefined ? 'store_unavailable' : undefined), send: { key: manifest.telemetryKey ?? '', fetch },
    machine: { appVersion: manifest.version, platform: process.platform, arch: arch(), osRelease: release() },
  });
}
