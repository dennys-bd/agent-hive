import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pluginSource } from '../src/hooks-settings.js';

const PLUGIN = pluginSource();
const read = (...parts: string[]): Promise<string> => readFile(join(PLUGIN, ...parts), 'utf8');
const skill = (name: string): Promise<string> => read('skills', name, 'SKILL.md.liquid');
const SKILLS = ['benchmark', 'build', 'decomposition', 'plan', 'pr', 'spec']; // not setup (#1412): it works on the workspace and reads no task

test('every skill reads the task through hive_task alone, whatever its source (#7, #431, #432, #433, #434, #622)', async () => {
  for (const name of SKILLS) {
    const text = await skill(name);
    assert.ok(text.includes('as `hive_task` answers it'), `${name} names the task tool itself`);
    assert.doesNotMatch(text, /gh issue|branch name|under "The task"/, `${name} has no source of its own to fall back on: outside the Hive it has only its argument`);
  }
  const decomposition = await skill('decomposition');
  for (const part of ['`task: null`', 'Nothing else is read for the goal', 'only names an issue (`36`, `#36`, its link) is no goal', 'ask the user for the goal and stop']) assert.ok(decomposition.includes(part), part);
  assert.doesNotMatch(decomposition, /GitHub|\bgh /, 'the goal\'s source is the Hive\'s: the skill names none');
});
