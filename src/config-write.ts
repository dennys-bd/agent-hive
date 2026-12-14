// hive.config.json's one writer (#657): the settings save and the boot's starting config write it the same way, through a temp file and a
// rename, so a reader never sees half a file. Out of server.ts, which is over 400 lines, so the boot writes before any server exists.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE } from './config.js';
import { replaceFile } from './replace-file.js';
import type { Config } from './types.js';

export async function writeConfigFile(home: string, config: Config): Promise<void> {
  const path = join(home, CONFIG_FILE);
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`);
  await replaceFile(tmp, path);
}
