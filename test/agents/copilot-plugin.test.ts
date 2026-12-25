import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { copilotPluginDir, prepareCopilotWorkspace, removeCopilotWorkspace, withModel, withoutModel } from '../../src/agents/copilot-plugin.js';
import { tempDir } from '../temp-dir.js';

// Copilot's own copy of a workspace's plugin folder (#1130): Claude's model: lines never reach it, since Copilot Free fails any dispatch of an
// agent file that names a model.
const WITH_MODEL = '---\nname: reviewer\ndescription: Reviews.\nmodel: sonnet\ntools: Read\n---\n\nmodel: in the body stays.\n';
const STRIPPED = '---\nname: reviewer\ndescription: Reviews.\ntools: Read\n---\n\nmodel: in the body stays.\n';
const SKILL = '---\nname: go\nmodel: sonnet\n---\nGo.\n';

test('a plugin folder\'s Copilot copy is <parent>/.copilot/<folder>, beside Codex\'s roles (#1130)', () => {
  assert.equal(copilotPluginDir(join('/h', 'plugins', 'a')), join('/h', 'plugins', '.copilot', 'a'));
});

test('the Copilot copy of a folder on another machine is named in that machine\'s paths, on every OS (#1330)', () => {
  assert.equal(copilotPluginDir('C:\\h\\plugins\\a', win32), 'C:\\h\\plugins\\.copilot\\a');
  assert.equal(copilotPluginDir('/home/u/plugins/a', posix), '/home/u/plugins/.copilot/a');
});

test('withoutModel drops the frontmatter\'s model: line only, LF or CRLF; a file without one or without frontmatter is unchanged (#1130)', () => {
  assert.equal(withoutModel(WITH_MODEL), STRIPPED);
  assert.equal(withoutModel(WITH_MODEL.replace(/\n/g, '\r\n')), STRIPPED.replace(/\n/g, '\r\n'));
  assert.equal(withoutModel(STRIPPED), STRIPPED);
  assert.equal(withoutModel('model: sonnet\nno fence\n'), 'model: sonnet\nno fence\n');
  assert.equal(withoutModel('---\nname: x\n  model: nested\n---\n'), '---\nname: x\n  model: nested\n---\n', 'an indented line is no top-level key');
  assert.equal(withoutModel('---\r\nname: x\nmodel: a\r\n---\nmodel: b\n'), '---\r\nname: x\n---\nmodel: b\n', 'mixed line ends keep their own');
  assert.equal(withoutModel('﻿---\nmodel: a\n--- \nx\n'), '﻿---\n--- \nx\n', 'a BOM and a fence with trailing blanks');
  assert.equal(withoutModel('---\nmodel: a\nno closing fence\n'), '---\nmodel: a\nno closing fence\n');
});

test('prepare copies every file of the folder, strips model: from its agents only, and leaves the shared folder untouched (#1130)', async (t) => {
  const dir = join(await tempDir(t, 'plugins-'), 'a');
  await mkdir(join(dir, 'agents'), { recursive: true });
  await mkdir(join(dir, 'skills', 'go'), { recursive: true });
  await writeFile(join(dir, 'agents', 'reviewer.md'), WITH_MODEL);
  await writeFile(join(dir, 'skills', 'go', 'SKILL.md'), SKILL);
  await prepareCopilotWorkspace(dir, new Map());
  const copy = copilotPluginDir(dir);
  assert.equal(await readFile(join(copy, 'agents', 'reviewer.md'), 'utf8'), STRIPPED);
  assert.equal(await readFile(join(copy, 'skills', 'go', 'SKILL.md'), 'utf8'), SKILL, 'a skill is copied as is');
  assert.equal(await readFile(join(dir, 'agents', 'reviewer.md'), 'utf8'), WITH_MODEL, 'Claude\'s folder keeps its model');
});

test('prepare wipes what the previous copy had; remove takes the copy away (#1130)', async (t) => {
  const dir = join(await tempDir(t, 'plugins-'), 'a');
  await mkdir(join(dir, 'agents'), { recursive: true });
  await writeFile(join(dir, 'agents', 'old.md'), WITH_MODEL);
  await prepareCopilotWorkspace(dir, new Map());
  await writeFile(join(dir, 'agents', 'new.md'), WITH_MODEL);
  await rm(join(dir, 'agents', 'old.md'));
  await prepareCopilotWorkspace(dir, new Map());
  const copy = copilotPluginDir(dir);
  assert.deepEqual([existsSync(join(copy, 'agents', 'old.md')), existsSync(join(copy, 'agents', 'new.md'))], [false, true]);
  await removeCopilotWorkspace(dir);
  assert.equal(existsSync(copy), false);
});

test('prepare copies a folder with no agents folder (#1130)', async (t) => {
  const dir = join(await tempDir(t, 'plugins-'), 'a');
  await mkdir(join(dir, 'skills'), { recursive: true });
  await prepareCopilotWorkspace(dir, new Map());
  assert.equal(existsSync(join(copilotPluginDir(dir), 'skills')), true);
});

const WITH_TIER = '---\nname: reviewer\ndescription: Reviews.\ntools: Read\nmodel: "gpt-5-mini"\n---\n\nmodel: in the body stays.\n';

test('withModel writes the model as the frontmatter\'s last line, a JSON string, in the file\'s line ending; no model or no frontmatter leaves it (#1131)', () => {
  assert.equal(withModel(STRIPPED, 'gpt-5-mini'), WITH_TIER);
  assert.equal(withModel(STRIPPED.replace(/\n/g, '\r\n'), 'gpt-5-mini'), WITH_TIER.replace(/\n/g, '\r\n'));
  assert.equal(withModel(STRIPPED, undefined), STRIPPED);
  assert.equal(withModel('no fence\n', 'gpt-5-mini'), 'no fence\n');
  assert.equal(withModel('---\nname: x\nno closing fence\n', 'gpt-5-mini'), '---\nname: x\nno closing fence\n');
  assert.equal(withModel('---\nname: x\n---\n', 'a: "b"\n'), '---\nname: x\nmodel: "a: \\"b\\"\\n"\n---\n', 'no name can break the header');
});

test('prepare writes the model its file maps to into the copy, after Claude\'s model is stripped; a file the map lacks gets none (#1131)', async (t) => {
  const dir = join(await tempDir(t, 'plugins-'), 'a');
  await mkdir(join(dir, 'agents'), { recursive: true });
  await writeFile(join(dir, 'agents', 'reviewer.md'), WITH_MODEL);
  await writeFile(join(dir, 'agents', 'other.md'), WITH_MODEL);
  await prepareCopilotWorkspace(dir, new Map([['reviewer.md', 'gpt-5-mini']]));
  const copy = copilotPluginDir(dir);
  assert.equal(await readFile(join(copy, 'agents', 'reviewer.md'), 'utf8'), WITH_TIER);
  assert.equal(await readFile(join(copy, 'agents', 'other.md'), 'utf8'), STRIPPED);
});
