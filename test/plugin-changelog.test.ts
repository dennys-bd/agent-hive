import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pluginSource } from '../src/hooks-settings.js';
import { CHANGELOG_FILE, type Changelog, noteFor, readChangelog } from '../src/plugin-changelog.js';
import { fakeLog } from './fakes.js';
import { tempDir } from './temp-dir.js';

const LOG: Changelog = {
  '0.1.0': { 'hive:spec': { '## Input': 'too old' } },
  '0.2.0': { 'hive:spec': { '## Input': 'reads the issue anywhere' } },
  '0.10.0': { 'hive:spec': { '## Input': 'newest in range' } },
  '0.11.0': { 'hive:spec': { '## Input': 'too new' } },
  '0.9.0': { 'hive:spec': { '## Output': 'only output' } },
  next: { 'hive:spec': { '## Input': 'not a version' } },
};

test('noteFor answers the newest note in (from, to] by number, not by text; a heading, item or range with none answers undefined (#492)', () => {
  assert.equal(noteFor(LOG, 'hive:spec', '## Input', '0.1.0', '0.10.0'), 'newest in range');
  assert.equal(noteFor(LOG, 'hive:spec', '## Input', '0.1.0', '0.9.0'), 'reads the issue anywhere');
  assert.equal(noteFor(LOG, 'hive:spec', '## Output', '0.1.0', '0.10.0'), 'only output');
  assert.equal(noteFor(LOG, 'hive:spec', '## Steps', '0.1.0', '0.11.0'), undefined, 'a heading miss');
  assert.equal(noteFor(LOG, 'hive:build', '## Input', '0.1.0', '0.11.0'), undefined, 'an item miss');
  assert.equal(noteFor(LOG, 'hive:spec', '## Input', '0.10.0', '0.10.0'), undefined, 'from is excluded');
  assert.equal(noteFor(LOG, 'hive:spec', '## Input', 'beta', '0.10.0'), undefined, 'a from that is not x.y.z');
});

test('readChangelog reads the file, answers {} for a missing one silently, and logs once and answers {} for a malformed one (#492)', async (t) => {
  const dir = await tempDir(t, 'changelog-');
  const quiet = fakeLog();
  assert.deepEqual(await readChangelog(dir, quiet.log), {});
  assert.deepEqual(quiet.lines, []);
  await writeFile(join(dir, CHANGELOG_FILE), '# notes\n0.2.0:\n  hive:spec:\n    "## Input": accepts the issue number anywhere\n');
  assert.deepEqual(await readChangelog(dir, quiet.log), { '0.2.0': { 'hive:spec': { '## Input': 'accepts the issue number anywhere' } } });
  await writeFile(join(dir, CHANGELOG_FILE), '# only a comment\n');
  assert.deepEqual(await readChangelog(dir, quiet.log), {}, 'an empty map');
  for (const bad of ['0.2.0: [not, a, map]\n', '0.2.0:\n  hive:spec:\n    "## Input": 3\n', 'a: [\n']) {
    const noisy = fakeLog();
    await writeFile(join(dir, CHANGELOG_FILE), bad);
    assert.deepEqual(await readChangelog(dir, noisy.log), {});
    assert.equal(noisy.lines.length, 1, noisy.lines.join('\n'));
    assert.match(noisy.lines[0] ?? '', /^WARN plugin changelog: changelog\.yaml: /);
    assert.ok(!(noisy.lines[0] ?? '').includes(dir), noisy.lines[0]);
  }
});

test('noteFor never answers an inherited property: a heading or item named like an Object method is a miss (#492)', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(noteFor(LOG, 'hive:spec', name, '0.1.0', '0.11.0'), undefined, `heading ${name}`);
    assert.equal(noteFor(LOG, name, '## Input', '0.1.0', '0.11.0'), undefined, `item ${name}`);
  }
});

test('readChangelog is silent only on a missing file: another read error logs once, naming the file and never the absolute path (#492)', async (t) => {
  const dir = await tempDir(t, 'changelog-');
  await mkdir(join(dir, CHANGELOG_FILE)); // a directory: EISDIR on read
  const noisy = fakeLog();
  assert.deepEqual(await readChangelog(dir, noisy.log), {});
  assert.equal(noisy.lines.length, 1, noisy.lines.join('\n'));
  assert.match(noisy.lines[0] ?? '', /^WARN plugin changelog: changelog\.yaml: /);
  assert.ok(!(noisy.lines[0] ?? '').includes(dir), noisy.lines[0]);
});

// The text of a shipped item by its id: a skill, else an agent, a template or plain
async function shippedText(id: string): Promise<string> {
  const name = id.replace(/^hive:/, '');
  for (const path of [`skills/${name}/SKILL.md.liquid`, `agents/${name}.md.liquid`, `agents/${name}.md`]) {
    const file = join(pluginSource(), path);
    if (await access(file).then(() => true, () => false)) return readFile(file, 'utf8');
  }
  return assert.fail(`${id} is no shipped item`);
}

test('the shipped changelog reads clean, tells of /hive:setup, and names only items and headings that exist (#1412)', async () => {
  const { log, lines } = fakeLog();
  const changelog = await readChangelog(pluginSource(), log);
  assert.deepEqual(lines, []);
  assert.ok(noteFor(changelog, 'hive:setup', '# /hive:setup', '0.1.0', '0.2.0'), 'an update from 0.1.0 shows the note');
  for (const [id, notes] of Object.values(changelog).flatMap((items) => Object.entries(items))) {
    const headings = (await shippedText(id)).split(/\r?\n/);
    for (const heading of Object.keys(notes)) assert.ok(headings.includes(heading), `${id} has no heading ${heading}`);
  }
});
