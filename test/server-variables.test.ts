import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { parseConfig } from '../src/config.js';
import type { RenderConfig } from '../src/plugin-render.js';
import { NAME_MESSAGE, registerVariableRoutes, SAVE_MESSAGE, WORKSPACE_MESSAGE } from '../src/server-variables.js';
import type { Config, VariablesRead } from '../src/types.js';
import { join } from 'node:path';
import { put } from './custom-fixture.js';
import { combConfig, fakeLog, GITHUB_ENTRY } from './fakes.js';
import { tempDir } from './temp-dir.js';

// PUT / DELETE /workspaces/:workspace/variables/:name (#621, decision 11): one value at a time, on the settings chain, one workspace re-rendered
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

test('PUT sets one of a workspace\'s variables and DELETE removes it: each saves the config and re-renders that workspace alone (#621, decision 11)', async (t) => {
  const r = await serve(t);
  assert.deepEqual(await call(r.base, 'PUT', '/workspaces/hive/variables/specsDir', { value: 'design/specs' }), [200, { variables: { keep: 'x', specsDir: 'design/specs' } }]);
  assert.deepEqual(await call(r.base, 'PUT', '/workspaces/hive/variables/quick', { value: false }), [200, { variables: { keep: 'x', specsDir: 'design/specs', quick: false } }]);
  assert.deepEqual(await call(r.base, 'PUT', '/workspaces/hive/variables/chatLanguage', { value: null }), [200, { variables: { keep: 'x', specsDir: 'design/specs', quick: false, chatLanguage: null } }]);
  assert.deepEqual(await call(r.base, 'DELETE', '/workspaces/hive/variables/keep'), [200, { variables: { specsDir: 'design/specs', quick: false, chatLanguage: null } }]);
  assert.deepEqual(await call(r.base, 'DELETE', '/workspaces/hive/variables/never'), [200, { variables: { specsDir: 'design/specs', quick: false, chatLanguage: null } }], 'a name not set removes nothing');
  assert.equal(r.saved.length, 5);
  assert.deepEqual(r.renders.map(([, only]) => only), [['hive'], ['hive'], ['hive'], ['hive'], ['hive']]);
  assert.equal(r.renders[4]?.[0], r.saved[4], 'the render reads the config just saved');
  assert.deepEqual(r.protocols.map(([name]) => name), ['hive', 'hive', 'hive', 'hive', 'hive'], 'its protocol files render its passages with the new values');
  assert.equal(r.protocols[4]?.[1], r.saved[4]?.mcp.off, 'with the tools the config turns off');
  assert.deepEqual(r.current().comb.workspaces.map((w) => w.variables), [{ specsDir: 'design/specs', quick: false, chatLanguage: null }, {}]);
});

test('a workspace and the global values take an integer, 0 and a negative one included (#1221)', async (t) => {
  const r = await serve(t);
  for (const value of [0, 3, -1]) {
    assert.deepEqual(await call(r.base, 'PUT', '/workspaces/site/variables/rounds', { value }), [200, { variables: { rounds: value } }]);
    assert.deepEqual(await call(r.base, 'PUT', '/variables/rounds', { value }), [200, { variables: { lang: 'en', rounds: value } }]);
  }
});

test('a 400 names the field: an unknown workspace, a name a template cannot declare, a value that is not a string, an integer, a boolean or null; nothing is saved (#621, decision 11)', async (t) => {
  const r = await serve(t);
  assert.deepEqual(await call(r.base, 'PUT', '/workspaces/nobody/variables/specsDir', { value: 'x' }), [400, { error: WORKSPACE_MESSAGE }]);
  assert.deepEqual(await call(r.base, 'DELETE', '/workspaces/nobody/variables/specsDir'), [400, { error: WORKSPACE_MESSAGE }]);
  for (const name of ['workspace', 'nestedRepos', '2fast', 'a-b']) assert.deepEqual(await call(r.base, 'PUT', `/workspaces/hive/variables/${name}`, { value: 'x' }), [400, { error: NAME_MESSAGE }], name);
  for (const body of [{ value: 1.5 }, { value: 2 ** 53 }, { value: ['x'] }, { value: { a: 1 } }, {}]) {
    const [status, answer] = await call(r.base, 'PUT', '/workspaces/hive/variables/specsDir', body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.match((answer as { error: string }).error, /^value: /);
  }
  assert.deepEqual([r.saved, r.renders, r.protocols], [[], [], []]);
});

test('a config the disk refuses is a 500 with no render, its cause logged by class only (#621)', async (t) => {
  const r = await serve(t, true);
  assert.deepEqual(await call(r.base, 'PUT', '/workspaces/hive/variables/specsDir', { value: 'x' }), [500, { error: SAVE_MESSAGE }]);
  assert.deepEqual([r.renders, r.protocols], [[], []]);
  assert.deepEqual(r.lines, ['ERROR variables hive: hive.config.json not written (Error)']);
});

test('a name like __proto__ is an own entry of the workspace\'s values, never its prototype (#621)', async (t) => {
  const r = await serve(t);
  const [status] = await call(r.base, 'PUT', '/workspaces/site/variables/__proto__', { value: 'x' });
  assert.equal(status, 200);
  const variables = r.current().comb.workspaces[1]?.variables ?? {};
  assert.equal(Object.getPrototypeOf(variables), Object.prototype);
  assert.deepEqual(Object.entries(variables), [['__proto__', 'x']]);
});

test('PUT sets a global value and DELETE removes it: each saves the config and re-renders every workspace (#1173)', async (t) => {
  const r = await serve(t);
  assert.deepEqual(await call(r.base, 'PUT', '/variables/chatLanguage', { value: 'pt-BR' }), [200, { variables: { lang: 'en', chatLanguage: 'pt-BR' } }]);
  assert.deepEqual(await call(r.base, 'PUT', '/variables/quick', { value: null }), [200, { variables: { lang: 'en', chatLanguage: 'pt-BR', quick: null } }]);
  assert.deepEqual(await call(r.base, 'DELETE', '/variables/lang'), [200, { variables: { chatLanguage: 'pt-BR', quick: null } }]);
  assert.equal(r.saved.length, 3);
  assert.deepEqual(r.renders.map(([, only]) => only), [undefined, undefined, undefined], 'every workspace');
  assert.equal(r.renders[2]?.[0], r.saved[2], 'the render reads the config just saved');
  assert.deepEqual(r.protocols.map(([name]) => name), ['hive', 'site', 'hive', 'site', 'hive', 'site'], 'every workspace\'s protocol files');
  assert.deepEqual(r.current().variables, { chatLanguage: 'pt-BR', quick: null });
  assert.deepEqual(r.current().comb.workspaces.map((w) => w.variables), [{ keep: 'x' }, {}], 'no workspace value moves');
});

test('a global write is refused with 400 for a bad name or value, and 500 when the config is not written (#1173)', async (t) => {
  const r = await serve(t);
  assert.deepEqual(await call(r.base, 'PUT', '/variables/1x', { value: 'a' }), [400, { error: NAME_MESSAGE }]);
  assert.deepEqual(await call(r.base, 'PUT', '/variables/workspace', { value: 'a' }), [400, { error: NAME_MESSAGE }]);
  assert.deepEqual(await call(r.base, 'DELETE', '/variables/1x'), [400, { error: NAME_MESSAGE }]);
  const [status] = await call(r.base, 'PUT', '/variables/lang', { value: 1.5 });
  assert.equal(status, 400);
  assert.equal(r.saved.length, 0);
  const failing = await serve(t, true);
  assert.deepEqual(await call(failing.base, 'PUT', '/variables/lang', { value: 'pt' }), [500, { error: SAVE_MESSAGE }]);
  assert.ok(failing.lines.some((line) => line.endsWith('variables (global): hive.config.json not written (Error)')));
  assert.equal(failing.renders.length, 0);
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
