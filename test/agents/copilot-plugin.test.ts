import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { copilotPluginDir, prepareCopilotWorkspace, removeCopilotWorkspace, withoutModel } from '../../src/agents/copilot-plugin.js';
import { tempDir } from '../temp-dir.js';

// Copilot's own copy of a workspace's plugin folder (#1130): Claude's model: lines never reach it, since Copilot Free fails any dispatch of an
// agent file that names a model.
const WITH_MODEL = '---\nname: reviewer\ndescription: Reviews.\nmodel: sonnet\ntools: Read\n---\n\nmodel: in the body stays.\n';
const STRIPPED = '---\nname: reviewer\ndescription: Reviews.\ntools: Read\n---\n\nmodel: in the body stays.\n';
const SKILL = '---\nname: go\nmodel: sonnet\n---\nGo.\n';

test('a plugin folder\'s Copilot copy is <parent>/.copilot/<folder>, beside Codex\'s roles (#1130)', () => {
  assert.equal(copilotPluginDir(join('/h', 'plugins', 'a')), join('/h', 'plugins', '.copilot', 'a'));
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
  await prepareCopilotWorkspace(dir);
  const copy = copilotPluginDir(dir);
  assert.equal(await readFile(join(copy, 'agents', 'reviewer.md'), 'utf8'), STRIPPED);
  assert.equal(await readFile(join(copy, 'skills', 'go', 'SKILL.md'), 'utf8'), SKILL, 'a skill is copied as is');
  assert.equal(await readFile(join(dir, 'agents', 'reviewer.md'), 'utf8'), WITH_MODEL, 'Claude\'s folder keeps its model');
});

test('prepare wipes what the previous copy had; remove takes the copy away (#1130)', async (t) => {
  const dir = join(await tempDir(t, 'plugins-'), 'a');
  await mkdir(join(dir, 'agents'), { recursive: true });
  await writeFile(join(dir, 'agents', 'old.md'), WITH_MODEL);
  await prepareCopilotWorkspace(dir);
  await writeFile(join(dir, 'agents', 'new.md'), WITH_MODEL);
  await rm(join(dir, 'agents', 'old.md'));
  await prepareCopilotWorkspace(dir);
  const copy = copilotPluginDir(dir);
  assert.deepEqual([existsSync(join(copy, 'agents', 'old.md')), existsSync(join(copy, 'agents', 'new.md'))], [false, true]);
  await removeCopilotWorkspace(dir);
  assert.equal(existsSync(copy), false);
});

test('prepare copies a folder with no agents folder (#1130)', async (t) => {
  const dir = join(await tempDir(t, 'plugins-'), 'a');
  await mkdir(join(dir, 'skills'), { recursive: true });
  await prepareCopilotWorkspace(dir);
  assert.equal(existsSync(join(copilotPluginDir(dir), 'skills')), true);
});
