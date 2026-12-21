import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { parseConfig } from '../src/config.js';
import type { RenderConfig } from '../src/plugin-render.js';
import { registerVariableRoutes, SAVE_MESSAGE } from '../src/server-variables.js';
import type { Config, VariablesRead } from '../src/types.js';
import { join } from 'node:path';
import { put } from './custom-fixture.js';
import { combConfig, fakeLog, GITHUB_ENTRY } from './fakes.js';
import { tempDir } from './temp-dir.js';

// The variables' routes (#1262): each write on the settings chain, every workspace rendered again
interface Rig { base: string; saved: Config[]; renders: [RenderConfig, readonly string[] | undefined][]; protocols: [string, readonly string[]][]; lines: string[]; current(): Config }

async function serve(t: TestContext, failSave = false): Promise<Rig> {
  const parsed = parseConfig(combConfig({ sources: [GITHUB_ENTRY] }));
  const [hive] = parsed.comb.workspaces;
    const [home, plugin] = [await tempDir(t, 'home-'), await tempDir(t, 'plugin-')];
  await put(plugin, {
    'skills/x/SKILL.md.liquid': '---\nname: x\ndescription: X\n---\n{{ flags }}\n{% if e2e %}{{ e2e }}{% endif %}\n',
    'skills/y/SKILL.md': '---\nname: y\ndescription: Y\n---\nshows {{ flags }} as text\n',
  });
  await put(join(home, 'custom', 'hive', 'x', 'mine'), {
    'version.json': JSON.stringify({ name: 'mine', from: 'original', workspaces: ['site'] }), 'files/SKILL.md.liquid': '---\nname: x\ndescription: X\n---\n\n{{ flags }}\n',
  });
  let config: Config = { ...parsed, variableDefinitions: { e2e: { type: 'text' } }, variables: { lang: 'en' }, comb: { ...parsed.comb, workspaces: [{ ...hive, variables: { keep: 'x' } }, { ...hive, name: 'site', path: '/site', variables: {} }] } };
  const saved: Config[] = [];
  const renders: [RenderConfig, readonly string[] | undefined][] = [];
  const protocols: [string, readonly string[]][] = [];
  const { log, lines } = fakeLog();
  const app = express();
  app.use(express.json());
  registerVariableRoutes(app, {
    requireLive: () => ({ runtime: { config } }),
    queueSave: (save) => save(),
    saveConfig: async (next) => {
      if (failSave) throw new Error('disk full');
      saved.push(next);
      config = next;
    },
    plugin: { write: async (next, only) => void renders.push([next, only]) },
    memory: { writeProtocol: async (name, off) => void protocols.push([name, off]) },
    log, home, pluginSource: plugin,
    passages: { list: async () => [{ id: 'p1', text: '---\nafter: identity\n---\nRun {{ e2e }}.\n' }] },
    hive: [{ name: 'flags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false }],
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, saved, renders, protocols, lines, current: () => config };
}

async function call(base: string, method: string, path: string, body?: unknown): Promise<[number, unknown]> {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return [res.status, await res.json()];
}

test('the value routes of the plugins view are gone (#1262)', async (t) => {
  const r = await serve(t);
  for (const path of ['/variables/lang', '/workspaces/hive/variables/lang']) {
    const res = await fetch(`${r.base}${path}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: 'x' }) });
    assert.equal(res.status, 404, path);
  }
  assert.deepEqual(r.saved, []);
});

test('GET /api/variables answers each definition, the values, the built-ins and who reads each name, a version and a passage included (#1262)', async (t) => {
  const r = await serve(t);
  const [status, read] = await call(r.base, 'GET', '/api/variables') as [number, VariablesRead];
  assert.equal(status, 200);
  assert.deepEqual(read.definitions.map((v) => [v.name, v.owner, v.type]), [['flags', 'hive', 'list'], ['e2e', 'user', 'text']]);
  assert.deepEqual(read.uses, {
    flags: [{ item: 'x', lines: [5] }, { item: 'x', version: 'mine', lines: [6] }],
    e2e: [{ item: 'x', lines: [6] }, { passage: 'p1', lines: [4] }],
  });
  assert.deepEqual(read.globals, { lang: 'en' });
  assert.deepEqual(read.variables, { hive: { keep: 'x' }, site: {} });
  assert.deepEqual(Object.keys(read.builtIns), ['hive', 'site']);
});

test('PUT /api/variables/:name saves the form in one write and renders every workspace again; a refusal writes nothing and names its field (#1262)', async (t) => {
  const r = await serve(t);
  const body = { create: true, definition: { type: 'list', values: ['x', 'y'] }, global: 'x', workspaces: { site: 'y' } };
  assert.deepEqual(await call(r.base, 'PUT', '/api/variables/mode', body), [200, { ok: true }]);
  assert.equal(r.saved.length, 1);
  assert.deepEqual([r.current().variableDefinitions.mode, r.current().variables.mode, r.current().comb.workspaces[1].variables.mode], [{ type: 'list', values: ['x', 'y'] }, 'x', 'y']);
  assert.deepEqual(r.renders.map(([, only]) => only), [undefined], 'every workspace');
  assert.deepEqual(r.protocols.map(([name]) => name), ['hive', 'site']);
  const [status, refusal] = await call(r.base, 'PUT', '/api/variables/mode', body) as [number, { code: string; field: string }];
  assert.deepEqual([status, refusal.code, refusal.field], [400, 'taken', 'name']);
  for (const bad of [{}, { workspaces: { site: 1.5 } }, { workspaces: {}, global: ['x'] }]) assert.equal((await call(r.base, 'PUT', '/api/variables/e2e', bad))[0], 400, JSON.stringify(bad));
  assert.equal(r.saved.length, 1);
});

test('DELETE /api/variables/:name removes the user\'s variable and its values; the Hive\'s is refused (#1262)', async (t) => {
  const r = await serve(t);
  await call(r.base, 'PUT', '/api/variables/e2e', { definition: { type: 'text' }, global: 'g', workspaces: { hive: 'w' } });
  assert.deepEqual(await call(r.base, 'DELETE', '/api/variables/e2e'), [200, { ok: true }]);
  assert.deepEqual([r.current().variableDefinitions, r.current().variables, r.current().comb.workspaces[0].variables], [{}, { lang: 'en' }, { keep: 'x' }]);
  assert.equal((await call(r.base, 'DELETE', '/api/variables/flags'))[0], 400);
});

test('a variable whose file could not be written answers 500 and keeps the live config (#1262)', async (t) => {
  const r = await serve(t, true);
  assert.deepEqual(await call(r.base, 'PUT', '/api/variables/e2e', { definition: { type: 'text' }, workspaces: {} }), [500, { error: SAVE_MESSAGE }]);
  assert.deepEqual(r.lines, ['ERROR variables e2e: hive.config.json not written (Error)']);
  assert.deepEqual(r.renders, []);
});
