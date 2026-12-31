import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createProposalStore, keptNames, proposalPath, type ProposalStore } from '../src/proposal-store.js';
import type { ProposalAsked, ProposalItem, WorkspaceProposal } from '../src/types.js';
import { fakeLog } from './fakes.js';
import { assertMode } from './posix-only.js';
import { tempDir } from './temp-dir.js';

// A workspace's proposal file (#1405): its edits, its one notifier and its end with the workspace
const AT = '2026-12-30T10:00:00.000Z';
const session = { runId: 'r1', activityId: 'local:app', agent: 'claude' } as const;
const ASKED: ProposalAsked = { at: AT, session };
const reason = { text: 'why', source: 'session' } as const;
const ITEMS: ProposalItem[] = [
  { kind: 'setup', value: 'RUN new', reason, id: 'i1', was: '', applied: false }, { kind: 'variable', name: 'lang', value: null, reason, id: 'i2', applied: false },
];
const proposal = (id: string): WorkspaceProposal => ({ id, at: AT, session, items: ITEMS });

interface Rig { home: string; store: ProposalStore; heard: string[]; lines: string[]; live: Set<string> }
async function rig(t: TestContext): Promise<Rig> {
  const home = await tempDir(t, 'home-');
  const { log, lines } = fakeLog();
  const heard: string[] = [];
  const live = new Set(['app', 'site']);
  return { home, heard, lines, live, store: createProposalStore({ home, log, isLive: (name) => live.has(name), notify: (name) => { heard.push(name); } }) };
}

test('a save replaces the pending proposal and ends the ask; one with nothing to propose leaves a quiet workspace (#1405)', async (t) => {
  const { store, heard } = await rig(t);
  assert.deepEqual(await store.read('app'), {});
  assert.deepEqual(await store.ask('app', ASKED), { asked: ASKED });
  assert.deepEqual(await store.save('app', proposal('p1')), { proposal: proposal('p1') });
  assert.deepEqual(await store.ask('app', ASKED), { asked: ASKED, proposal: proposal('p1') }, 'an ask keeps the pending proposal');
  await store.save('app', proposal('p2'));
  assert.deepEqual(await store.read('app'), { proposal: proposal('p2') }, 'as it was given, a blank `was` included');
  assert.deepEqual(await store.save('app', undefined), {});
  assert.deepEqual(heard, ['app', 'app', 'app', 'app', 'app'], 'once per write');
});

test('applying the last item, and a discard, close the proposal; another proposal\'s id changes nothing (#1405)', async (t) => {
  const { store, heard } = await rig(t);
  await store.save('app', proposal('p1'));
  assert.deepEqual((await store.markApplied('app', 'p1', ['i1'])).proposal?.items.map((i) => i.applied), [true, false]);
  heard.length = 0;
  await store.markApplied('app', 'p1', ['i1']);
  await store.markApplied('app', 'old', ['i2']);
  await store.discard('app', 'old');
  await store.save('site', undefined);
  assert.deepEqual(heard, [], 'nothing changed: nothing is written, nothing is heard');
  assert.deepEqual(await store.markApplied('app', 'p1', ['i2']), {});
  await store.save('app', proposal('p2'));
  assert.deepEqual(await store.discard('app', 'p2'), {});
  assert.deepEqual(await store.read('app'), {});
});

test('the file is this user\'s only, one per workspace, with no temp file left (#1405)', async (t) => {
  const { home, store } = await rig(t);
  await store.save('app', proposal('p1'));
  const path = proposalPath(home, 'app');
  assert.equal(path, join(home, 'proposals', 'app.json'));
  assert.deepEqual(await readdir(dirname(path)), ['app.json']);
  await assertMode(t, path, 0o600);
  await assertMode(t, dirname(path), 0o700);
});

test('an edit on a workspace that is gone writes nothing and is not heard (#1405)', async (t) => {
  const { home, store, heard, live } = await rig(t);
  live.delete('app');
  await store.save('app', proposal('p1'));
  assert.deepEqual(heard, []);
  await assert.rejects(readFile(proposalPath(home, 'app')), { code: 'ENOENT' });
});

test('retain removes the files of the workspaces not named and tells of each; other names are left alone (#1405)', async (t) => {
  const { home, store, heard } = await rig(t);
  await store.retain(['app']);
  assert.deepEqual(heard, [], 'no folder yet: nothing to remove');
  await store.save('app', proposal('p1'));
  await store.save('site', proposal('p2'));
  await writeFile(join(home, 'proposals', '%E0%A4%A.json'), '{}');
  await writeFile(join(home, 'proposals', 'site.json.tmp'), '{}');
  heard.length = 0;
  await store.retain(['app']);
  assert.deepEqual((await readdir(join(home, 'proposals'))).sort(), ['%E0%A4%A.json', 'app.json', 'site.json.tmp']);
  assert.deepEqual(heard, ['site']);
});

test('a file that cannot be removed does not keep the others: retain takes them, then fails (#1405)', async (t) => {
  const { home, store, heard } = await rig(t);
  await store.save('app', proposal('p1'));
  await store.save('site', proposal('p2'));
  await mkdir(join(home, 'proposals', 'blocked.json')); // a folder: rm refuses it on every platform
  heard.length = 0;
  await assert.rejects(store.retain([]));
  assert.deepEqual(await readdir(join(home, 'proposals')), ['blocked.json']);
  assert.deepEqual(heard.sort(), ['app', 'site']);
});

test('a file of another shape reads as quiet, is logged by its workspace and the error\'s class alone, and the next save replaces it (#1405)', async (t) => {
  const { home, store, lines } = await rig(t);
  await mkdir(join(home, 'proposals'));
  for (const file of [{ proposal: { ...proposal('p1'), items: [{ ...ITEMS[0], env: { A: 'hidden-value' } }] } }, { proposal: 'hidden-value' }]) {
    await writeFile(proposalPath(home, 'app'), JSON.stringify(file));
    assert.deepEqual(await store.read('app'), {});
  }
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /^WARN proposal app: .*\(ZodError\)$/);
  assert.doesNotMatch(lines.join('\n'), /hidden-value/);
  assert.deepEqual(await store.save('app', proposal('p3')), { proposal: proposal('p3') });
  assert.deepEqual(await store.read('app'), { proposal: proposal('p3') });
});

test('keptNames leaves out both names of each real rename, and every name stays when the map is none (#1405)', () => {
  assert.deepEqual(keptNames(['a', 'b', 'c'], { a: 'b', b: 'a', c: 'c' }), ['c'], 'a swap');
  assert.deepEqual(keptNames(['new', 'c'], { old: 'new' }), ['c']);
  for (const renames of [undefined, {}, ['a'], { a: 1 }]) assert.deepEqual(keptNames(['a', 'b'], renames), ['a', 'b']);
});

test('the kinds that reach the whole Hive are read back as they were saved (#1406)', async (t) => {
  const { store } = await rig(t);
  const memory = { name: 'memory', limit: 1, reservation: '1m' };
  const shared: ProposalItem[] = [
    { kind: 'command', name: 'test', create: { menu: false, timeout: '5m' }, value: { command: 'pnpm test', semaphore: memory }, reason, id: 'i1', applied: false },
    { kind: 'command', name: 'lint', value: { command: 'pnpm lint', semaphore: memory }, reason, id: 'i2', was: { command: 'npm run lint', semaphore: 'old' }, applied: false },
    { kind: 'semaphore', name: 'io', value: { limit: 2 }, reason, id: 'i3', was: { limit: 1 }, applied: true },
    { kind: 'formatter', language: 'typescript', tool: 'biome', value: { args: ['-x'] }, reason, id: 'i4', was: { args: [] }, applied: false },
    { kind: 'checker', language: 'cobol', tool: 'nope', value: { here: true }, reason, id: 'i5', applied: false },
    { kind: 'languageServer', language: 'python', value: { here: false }, reason, id: 'i6', was: { here: true }, applied: false },
  ];
  await store.save('app', { ...proposal('p1'), items: shared });
  assert.deepEqual((await store.read('app')).proposal?.items, shared);
});
