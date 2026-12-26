// What Codex's account shows, read from the real distro (#1334): a rollout and a stand-in codex, both in a folder of the test's own that
// info() points at, so the lane's own Codex and ~/.codex are never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCodexPlanLimits } from '../../src/agents/codex-limits.js';
import { codexModelsCache } from '../../src/codex-models.js';
import type { Machine } from '../../src/machine.js';
import { DAY, NOW, tokenCount } from '../codex-rollouts.js';
import { realWsl, within } from './real-wsl.js';

const EXECUTABLE = 0o755;
const READ_MS = 30_000;
const RESETS_AT = Math.floor(NOW / 1000) + 86_400;
const STAND_IN = '#!/bin/sh\necho \'{"models":[{"slug":"gpt-stand-in","visibility":"list"}]}\'\n';

test('a rollout of the distro gives its plan reading (#1334)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const codexHome = await freshDir();
  const folder = machine.paths.join(codexHome, 'sessions', ...DAY.split('/'));
  await machine.fs.mkdir(folder, { recursive: true });
  const limits = { primary: { used_percent: 40, window_minutes: 300, resets_at: RESETS_AT }, secondary: null };
  await machine.fs.writeFile(machine.paths.join(folder, 'rollout-a.jsonl'), `${tokenCount('2026-10-12T09:00:00.000Z', limits)}\n`);
  const reading = await readCodexPlanLimits({ fs: machine.fs, paths: machine.paths, info: () => ({ ...machine.info(), codexHome }) }, () => new Date(NOW));
  assert.deepEqual(reading.windows, { five_hour: { usedPercent: 40, resetsAt: new Date(RESETS_AT * 1000).toISOString() } });
});

test('a codex on the distro\'s path lists its models (#1334)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const bin = await freshDir();
  const codex = machine.paths.join(bin, 'codex');
  await machine.fs.writeFile(codex, STAND_IN);
  await machine.fs.chmod(codex, EXECUTABLE);
  const picked: Machine = { ...machine, info: () => ({ ...machine.info(), path: `${bin}:/usr/bin:/bin` }) };
  const cache = codexModelsCache(async () => ({ machine: picked }), { info: (line) => t.diagnostic(line) });
  cache.list();
  await within(READ_MS, async () => cache.list().length > 0, 'the distro\'s models');
  assert.deepEqual(cache.list(), [{ id: 'gpt-stand-in' }]);
});
