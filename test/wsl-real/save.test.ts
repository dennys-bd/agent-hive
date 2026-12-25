// A save that names only a folder (#1326), against the real wsl.exe and distro: the listing, the default distro and the distro's home are the
// ones the fakes of the other lanes stand in for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE } from '../../src/config.js';
import type { Config } from '../../src/types.js';
import { WSL_MACHINE_PREFIX } from '../../src/types.js';
import { toWindowsPath } from '../../src/wsl/wsl-paths.js';
import { workspacesAt } from '../fakes.js';
import { distroWorkspace, openHive, saveWorkspaces } from './hive-rig.js';
import { DISTRO, homeOf, realWsl } from './real-wsl.js';

test('a workspace saved by its UNC folder, or by a ~ one, is stored on the lane\'s distro under its absolute path (#1326)', async (t) => {
  const rig = realWsl(t);
  const repo = await distroWorkspace(rig);
  const home = await homeOf(rig.machine);
  assert.ok(repo.startsWith(`${home}/`), `${repo} under ${home}`);
  for (const folder of [toWindowsPath(DISTRO, repo), `~${repo.slice(home.length)}`]) {
    await t.test(folder, async (t) => {
      const hive = await openHive(t); // a home each: the second save must be a new workspace's too
      const saved = await saveWorkspaces(hive.base, workspacesAt(folder).map((w) => ({ ...w, machine: undefined })));
      assert.equal(saved.status, 200, `${await saved.text()}\n${hive.lines.join('\n')}`);
      const { comb } = JSON.parse(await readFile(join(hive.home, CONFIG_FILE), 'utf8')) as Config;
      assert.deepEqual(comb.workspaces.map((w) => [w.machine, w.path]), [[`${WSL_MACHINE_PREFIX}${DISTRO}`, repo]]);
    });
  }
});
