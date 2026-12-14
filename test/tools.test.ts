import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExec } from '../src/exec-path.js';
import { detectTools, VERSION_TIMEOUT_MS } from '../src/tools.js';
import type { Exec } from '../src/types.js';

test('detectTools runs `<tool> --version` for git, gh and glab with a 5-second timeout and keeps the first line as the version (#657)', async () => {
  const calls: unknown[][] = [];
  const exec: Exec = async (file, args, opts) => {
    calls.push([file, ...args, opts?.timeout]);
    return { stdout: `${file} version 1.2.3\nmore lines\n` };
  };
  assert.deepEqual(await detectTools(exec), [
    { tool: 'git', available: true, version: 'git version 1.2.3' },
    { tool: 'gh', available: true, version: 'gh version 1.2.3' },
    { tool: 'glab', available: true, version: 'glab version 1.2.3' },
  ]);
  assert.deepEqual(calls, [['git', '--version', 5000], ['gh', '--version', 5000], ['glab', '--version', 5000]]);
  assert.equal(VERSION_TIMEOUT_MS, 5000);
});

test('a rejected run is not found, one killed by the timeout too, and an empty stdout is found with no version; nothing throws (#657)', async () => {
  const exec: Exec = async (file, _args, opts) => {
    if (file === 'gh') throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
    // what execFile rejects with once `timeout` passes: the child killed by SIGTERM
    if (file === 'glab') throw Object.assign(new Error('Command failed: glab --version'), { killed: true, signal: 'SIGTERM', timeout: opts?.timeout });
    return { stdout: '' };
  };
  assert.deepEqual(await detectTools(exec), [{ tool: 'git', available: true }, { tool: 'gh', available: false }, { tool: 'glab', available: false }]);
});

test('on win32 each tool resolves through resolveExec for that platform: the .exe on PATH runs, one found nowhere is not found (#657)', async () => {
  const files = new Set(['C:\\Git\\cmd\\git.exe', 'C:\\gh\\gh.exe']);
  const ran: string[] = [];
  const exec = createExec({
    platform: 'win32', env: { PATH: 'C:\\Git\\cmd;C:\\gh' }, dirsFor: () => [], isFile: (file) => files.has(file),
    run: async (file) => { ran.push(file); return { stdout: 'v1\r\n' }; },
  });
  assert.deepEqual(await detectTools(exec), [{ tool: 'git', available: true, version: 'v1' }, { tool: 'gh', available: true, version: 'v1' }, { tool: 'glab', available: false }]);
  assert.deepEqual([...ran].sort(), ['C:\\Git\\cmd\\git.exe', 'C:\\gh\\gh.exe']);
});
