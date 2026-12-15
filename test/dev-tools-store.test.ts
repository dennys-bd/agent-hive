import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDevToolsStore, DEV_TOOLS_FILE } from '../src/dev-tools-store.js';
import { fakeLog } from './fakes.js';
import { tempDir } from './temp-dir.js';

// The Developer Tools history in the home (#937)
const APP = 'com.example.terminal';

test('a missing file, broken JSON or a record of another shape reads as no history (#937)', async (t) => {
  const home = await tempDir(t, 'devtools-');
  const { log } = fakeLog();
  assert.equal(createDevToolsStore(home, log).get(APP), undefined);
  for (const text of ['{oops', '[1]', 'null', JSON.stringify({ [APP]: { wasAllowed: 'yes', losses: 0 } }), JSON.stringify({ [APP]: { wasAllowed: true, losses: -1 } })]) {
    await writeFile(join(home, DEV_TOOLS_FILE), text);
    assert.equal(createDevToolsStore(home, log).get(APP), undefined, text);
  }
});

test('a record is kept per app and read back by the next boot (#937)', async (t) => {
  const home = await tempDir(t, 'devtools-');
  const { log } = fakeLog();
  const store = createDevToolsStore(home, log);
  store.set(APP, { wasAllowed: false, losses: 1, notAllowedIn: '10:5' });
  store.set('com.example.other', { wasAllowed: true, losses: 0 });
  const next = createDevToolsStore(home, log);
  assert.deepEqual(next.get(APP), { wasAllowed: false, losses: 1, notAllowedIn: '10:5' });
  assert.deepEqual(next.get('com.example.other'), { wasAllowed: true, losses: 0 });
});

test('a record that did not change is not written again (#937)', async (t) => {
  const home = await tempDir(t, 'devtools-');
  const store = createDevToolsStore(home, fakeLog().log);
  store.set(APP, { wasAllowed: true, losses: 0 });
  await writeFile(join(home, DEV_TOOLS_FILE), 'untouched');
  store.set(APP, { wasAllowed: true, losses: 0 });
  assert.equal(await readFile(join(home, DEV_TOOLS_FILE), 'utf8'), 'untouched');
});

test('a failed write is logged and the record stays in memory (#937)', async (t) => {
  const home = await tempDir(t, 'devtools-');
  await mkdir(join(home, DEV_TOOLS_FILE)); // the rename onto a directory fails
  const { log, lines } = fakeLog();
  const store = createDevToolsStore(home, log);
  store.set(APP, { wasAllowed: true, losses: 0 });
  assert.deepEqual(store.get(APP), { wasAllowed: true, losses: 0 });
  assert.ok(lines.some((line) => line.startsWith('ERROR dev tools: dev-tools.json not written: ')), lines.join('\n'));
});
