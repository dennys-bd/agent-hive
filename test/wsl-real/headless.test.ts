// A headless run in the real distro (#1333): the lane has no claude login, so a stand-in answers with what it read on stdin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runHeadless } from '../../src/headless-run.js';
import { NO_ACCOUNTS } from '../fixtures/accounts.js';
import { homeOf, realWsl } from './real-wsl.js';

const EXECUTABLE = 0o755;
const STAND_IN = `#!/bin/sh
prompt="$(cat)"
printf '{"type":"result","is_error":false,"structured_output":{"text":"%s","cwd":"%s"}}' "$prompt" "$PWD"
`;

test('a claude in ~/.local/bin of the distro answers a headless run, whose folder goes (#1333)', async (t) => {
  const { machine, removeAfter } = realWsl(t);
  const bin = machine.paths.join(await homeOf(machine), '.local', 'bin');
  const claude = machine.paths.join(bin, 'claude');
  await machine.fs.mkdir(bin, { recursive: true });
  removeAfter(claude);
  await machine.fs.writeFile(claude, STAND_IN);
  await machine.fs.chmod(claude, EXECUTABLE);
  const result = await runHeadless({ agent: 'claude', prompt: 'the prompt', schema: { type: 'object' }, signal: new AbortController().signal, machine }, { account: NO_ACCOUNTS });
  assert.ok('answer' in result, JSON.stringify(result));
  const { text, cwd } = JSON.parse(result.answer) as { text: string; cwd: string };
  assert.equal(text, 'the prompt');
  assert.match(cwd, /\/hive-headless-[^/]+$/);
  await assert.rejects(machine.fs.stat(cwd), { code: 'ENOENT' });
});
