import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as prompts from '../src/flow-template-prompts.js';
import { HANDOFF_PROMPT } from '../src/spawn.js';
import { renderedPlugin } from './rendered-plugin.js';

// #1262: no shipped item reads a key of the task's result that nothing shipped writes, and the skills find a document by one rule

const flat = (text: string): string => text.replace(/\s+/g, ' ');
const words = (text: string): string[] => [...text.matchAll(/`([A-Za-z]\w*)`/g)].map((m) => m[1]);
const HIVE_KEYS = ['ci', 'verdict']; // the Hive writes these itself
const USER_KEYS = ['brief']; // a discovery stage of the user's own flow writes it
const LOOKUP = /- Documents \(([^)]*)\): (.*?), and a path it names is read only inside the worktree or the docs repository\./;

/** The keys a text reads, and what is left of it once each form that reads one is taken out. */
function readsOf(text: string): { keys: string[]; rest: string } {
  const keys: string[] = [];
  const take = (pattern: RegExp, of: (m: RegExpMatchArray) => string[]) => (from: string): string =>
    from.replace(pattern, (...m) => { keys.push(...of(m as unknown as RegExpMatchArray)); return ''; });
  const steps = [
    take(/\{result\.([A-Za-z]\w*)[^}]*\}/g, (m) => [m[1]]),
    take(/`([A-Za-z]\w*)` in the task's `result`/g, (m) => [m[1]]),
    take(/its key in the task's `result` \(([^)]*)\)/g, (m) => words(m[1])),
    take(new RegExp(LOOKUP, 'g'), (m) => words(m[1])),
  ];
  return { keys, rest: steps.reduce((acc, step) => step(acc), flat(text)) };
}

/** The keys a text writes: hive_handoff's kinds, and the result a skill ends with. */
function writesOf(text: string): string[] {
  const prose = flat(text);
  return [
    ...[...prose.matchAll(/save it with `?hive_handoff`?, kind [`"](\w+)[`"]/g)].map((m) => m[1]),
    ...[...prose.matchAll(/The run's result is (.*?)\. /g)].flatMap((m) => words(m[1])),
    ...[...prose.matchAll(/The run's result is `(\w+)`/g)].map((m) => m[1]),
  ];
}

async function shipped(dir: string): Promise<Map<string, string>> {
  const skills = (await readdir(join(dir, 'skills'))).map((name) => `skills/${name}/SKILL.md`);
  const agents = (await readdir(join(dir, 'agents'))).map((name) => `agents/${name}`);
  const files = await Promise.all([...skills, ...agents].map(async (path): Promise<[string, string]> => [path, await readFile(join(dir, path), 'utf8')]));
  const texts = Object.entries<unknown>(prompts).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  return new Map([...files, ...texts, ['HANDOFF_PROMPT', HANDOFF_PROMPT]]);
}

function unwritten(items: ReadonlyMap<string, string>): string[] {
  const written = new Set([...[...items.values()].flatMap(writesOf), ...HIVE_KEYS, ...USER_KEYS]);
  return [...items].flatMap(([name, text]) => readsOf(text).keys.filter((key) => !written.has(key)).map((key) => `${name}: ${key}`));
}

test('every key a shipped skill, agent or prompt reads is written by a shipped one, or by the Hive (#1262)', async (t) => {
  const items = await shipped(await renderedPlugin(t));
  const read = new Set([...items.values()].flatMap((text) => readsOf(text).keys));
  for (const key of ['spec', 'plan', 'walkthrough', 'designBrief', 'design', 'systemDesign', 'brief']) assert.ok(read.has(key), `${key} is read`);
  assert.deepEqual(unwritten(items), []);
  for (const [name, text] of items) assert.doesNotMatch(readsOf(text).rest, /task's `result`/, `${name} reads the result in a form this test does not know`);
});

test('a kind renamed in the designer alone fails the key test (#1262)', async (t) => {
  const items = await shipped(await renderedPlugin(t));
  const renamed = new Map([...items].map(([name, text]) => [name, name === 'agents/designer.md' ? text.replaceAll('kind `design`', 'kind `screens`') : text] as const)
    .filter(([name]) => name !== 'UI_DESIGN_PROMPT'));
  assert.ok(unwritten(renamed).some((line) => line.endsWith(': design')));
});

test('spec, plan, build and decomposition hold the same lookup but for the kinds (#1262)', async (t) => {
  const items = await shipped(await renderedPlugin(t));
  const lookups = ['spec', 'plan', 'build', 'decomposition'].map((skill) => {
    const found = LOOKUP.exec(flat(items.get(`skills/${skill}/SKILL.md`)!));
    assert.ok(found, `${skill} has the lookup`);
    return { kinds: words(found[1]), rule: found[2] };
  });
  assert.equal(new Set(lookups.map((l) => l.rule)).size, 1);
  assert.deepEqual(lookups.map((l) => l.kinds), [['brief', 'design', 'systemDesign'], ['design', 'systemDesign'], ['design', 'systemDesign'], ['brief', 'design', 'systemDesign']]);
});
