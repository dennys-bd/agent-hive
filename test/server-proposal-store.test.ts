import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG_FILE, parseConfig } from '../src/config.js';
import { initialState } from '../src/orchestrator.js';
import { createProposalStore } from '../src/proposal-store.js';
import { createServer } from '../src/server.js';
import type { Workspace } from '../src/types.js';
import { combConfig, tempHive, withToplevel, workspacesAt } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// A proposal's file through the server (#1405): it goes with its workspace, and the page hears of it on the state stream
const EVENT = /event: proposal\ndata: (.*)\n\n/g;

interface Rig { workspaces: Workspace[]; files(): Promise<string[]>; save(body: object): Promise<number>; events(): Promise<Response> }

// A Hive booted on the workspaces a, b and c, each with a stored proposal, and one more of a workspace its config does not have
async function boot(t: TestContext): Promise<Rig> {
  const { home } = await tempHive(t);
  const workspaces: Workspace[] = [];
  for (const name of ['a', 'b', 'c']) workspaces.push({ ...workspacesAt(await realpath(await tempDir(t, `${name}-`)))[0], name });
  const raw = combConfig({ workspaces, stages: [{ name: 'dev', from: {} }] }); // no source: a stage may not read a board
  await writeFile(join(home, CONFIG_FILE), JSON.stringify(raw));
  const seed = createProposalStore({ home, isLive: () => true, notify: () => undefined, log: { warn: () => undefined } });
  const session = { runId: 'r1', activityId: 'local:a', agent: 'claude' } as const;
  for (const name of ['a', 'b', 'c', 'gone']) await seed.ask(name, { at: '2026-12-30T10:00:00.000Z', session });
  const server = createServer({
    secret: SECRET, home, exec: withToplevel(async () => ({ stdout: '' })), runtime: { config: parseConfig(raw), sources: new Map() }, state: { ...initialState(0), workspaces: ['a', 'b', 'c'] },
  });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  return {
    workspaces,
    files: async () => (await readdir(join(home, 'proposals'))).sort(),
    save: async (body) => (await hiveFetch(`${base}/settings`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify({ prefix: 'HIVE', ...body }) })).status,
    events: () => hiveFetch(`${base}/events`),
  };
}

// The first proposal event of the state stream
async function firstEvent(stream: Response): Promise<unknown> {
  const reader = stream.body?.getReader() ?? assert.fail('no stream');
  const decoder = new TextDecoder();
  for (let text = ''; ; ) {
    const { done, value } = await reader.read();
    assert.equal(done, false, 'the stream ended first');
    text += decoder.decode(value, { stream: true });
    const [match] = text.matchAll(EVENT);
    if (match === undefined) continue;
    await reader.cancel();
    return JSON.parse(match[1] ?? '');
  }
}

test('a boot removes the proposal of a workspace its config does not have; a removed workspace\'s goes with it, and the page hears its name (#1405)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t);
  assert.deepEqual(await hive.files(), ['a.json', 'b.json', 'c.json']);
  const stream = await hive.events();
  assert.equal(await hive.save({ workspaces: hive.workspaces.slice(0, 2) }), 200);
  assert.deepEqual(await hive.files(), ['a.json', 'b.json']);
  assert.deepEqual(await firstEvent(stream), { type: 'proposal', workspace: 'c' });
});

test('two workspaces that swap names lose their proposals; one the save leaves alone keeps its own (#1405)', { timeout: 60_000 }, async (t) => {
  const hive = await boot(t);
  const [a, b, c] = hive.workspaces;
  assert.equal(await hive.save({ workspaces: [{ ...a, name: 'b' }, { ...b, name: 'a' }, c], workspaceRenames: { a: 'b', b: 'a' } }), 200);
  assert.deepEqual(await hive.files(), ['c.json']);
});
