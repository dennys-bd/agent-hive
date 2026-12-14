// The packaged package.json, parsed (#1165): the one source of the repository the update check asks. Its own file because main.ts may not
// import node:fs; host-only in biome.jsonc, since the app's own bundle is not a task's disk.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function readPackage(appPath: string): Promise<unknown> {
  return JSON.parse(await readFile(join(appPath, 'package.json'), 'utf8')) as unknown;
}
