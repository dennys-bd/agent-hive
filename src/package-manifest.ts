import { readFile } from 'node:fs/promises';

const PACKAGE_JSON = new URL('../../package.json', import.meta.url); // from dist/src/, as DRAWIO_ROOT finds vendor/: a checkout's and the installer's root

/** What the app reads of its own package.json. telemetryKey (#761): PostHog's project token, which only a release build's manifest has. */
export interface Manifest { version: string; telemetryKey?: string }

export async function readManifest(url: URL = PACKAGE_JSON): Promise<Manifest> {
  const manifest: unknown = JSON.parse(await readFile(url, 'utf8'));
  const { version, telemetryKey } = (manifest ?? {}) as Record<string, unknown>;
  return { version: typeof version === 'string' ? version : '', ...(typeof telemetryKey === 'string' && telemetryKey !== '' ? { telemetryKey } : {}) };
}
