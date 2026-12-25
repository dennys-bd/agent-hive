import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { WingetJobs } from '../src/machine-local-winget.js';
import { registerInstallRoutes } from '../src/server-installs.js';
import type { WingetTool } from '../src/types.js';
import { WINGET_TOOLS, wingetCommand } from '../src/winget.js';

interface Rig { calls: string[]; ask(method: string, path?: string, body?: unknown): Promise<{ status: number; body: unknown }> }

async function serve(t: TestContext, { platform = 'win32', jobs = {}, language = 'en' }: { platform?: NodeJS.Platform; jobs?: Partial<WingetJobs>; language?: 'en' | 'pt' } = {}): Promise<Rig> {
  const calls: string[] = [];
  const fake: WingetJobs = {
    isAvailable: () => true, running: () => undefined, stateOf: () => undefined, close: () => undefined,
    start: (tool: WingetTool) => { calls.push(`start ${tool}`); return 'started'; },
    cancel: (tool: WingetTool) => { calls.push(`cancel ${tool}`); },
    ...jobs,
  };
  const app = express();
  app.use(express.json());
  registerInstallRoutes(app, { platform, jobs: fake, language: () => language });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/machines/local/installs`;
  return {
    calls,
    ask: async (method, path = '', body) => {
      const init = body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      const res = await fetch(`${base}${path}`, { method, ...init });
      return { status: res.status, body: await res.json() };
    },
  };
}

test('off win32 the three routes refuse and start nothing (#1337)', async (t) => {
  const r = await serve(t, { platform: 'darwin' });
  const refused = { status: 409, body: { error: 'installs from the Hive are for Windows only', code: 'not_windows' } };
  assert.deepEqual([await r.ask('GET'), await r.ask('POST', '/git'), await r.ask('DELETE', '/git')], [refused, refused, refused]);
  assert.deepEqual(r.calls, []);
});

test('GET answers every tool\'s command from the table and its last state, with no winget too (#1337)', async (t) => {
  const failed = { state: 'failed' as const, exitCode: 7, lines: ['no'] };
  const r = await serve(t, { jobs: { isAvailable: () => false, stateOf: (tool) => (tool === 'gh' ? failed : undefined) } });
  assert.deepEqual(await r.ask('GET'), {
    status: 200, body: { installs: WINGET_TOOLS.map((tool) => ({ tool, command: wingetCommand(tool), ...(tool === 'gh' ? { state: failed } : {}) })) },
  });
});

test('POST starts a tool of the table and reads nothing of the body; DELETE cancels (#1337)', async (t) => {
  const r = await serve(t);
  assert.deepEqual(await r.ask('POST', '/gh', { id: 'Evil.Package', command: 'calc' }), { status: 202, body: { state: 'running' } });
  assert.deepEqual(await r.ask('DELETE', '/gh'), { status: 200, body: {} });
  assert.deepEqual(r.calls, ['start gh', 'cancel gh']);
});

test('an unknown tool is not found (#1337)', async (t) => {
  const r = await serve(t);
  for (const tool of ['node', 'toString']) {
    assert.deepEqual(await r.ask('POST', `/${tool}`), { status: 404, body: { error: 'unknown tool' } });
    assert.deepEqual(await r.ask('DELETE', `/${tool}`), { status: 404, body: { error: 'unknown tool' } });
  }
  assert.deepEqual(r.calls, []);
});

test('no winget and a job running are refused in the Hive\'s language, with a code (#1337)', async (t) => {
  const none = await serve(t, { jobs: { start: () => 'no_winget' } });
  assert.deepEqual(await none.ask('POST', '/git'), {
    status: 409, body: { error: 'winget was not found, so the Hive cannot install Git for Windows: https://gitforwindows.org', code: 'no_winget' },
  });
  const busy = await serve(t, { jobs: { start: () => 'install_running', running: () => 'codex' }, language: 'pt' });
  assert.deepEqual(await busy.ask('POST', '/gh'), { status: 409, body: { error: 'Codex ainda está sendo instalado', code: 'install_running' } });
});
