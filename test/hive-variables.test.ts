import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HIVE_VARIABLES_FILE, readHiveVariables } from '../src/hive-variables.js';
import { pluginSource } from '../src/hooks-settings.js';
import { fakeLog } from './fakes.js';
import { tempDir } from './temp-dir.js';
import { valueProblem } from '../src/template-variables.js';

// The plugin's variables.yaml (#1262): the Hive's own definitions, read and checked
test('the shipped file reads with no error: 22 of the Hive\'s variables, each with its type and default (#1262)', () => {
  const { log, lines } = fakeLog();
  const read = readHiveVariables(pluginSource(), log);
  assert.deepEqual(lines, []);
  assert.equal(read.length, 22);
  assert.ok(read.every((v) => v.owner === 'hive' && !v.required));
  assert.deepEqual(read.find((v) => v.name === 'featureFlags'), { name: 'featureFlags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false });
  assert.deepEqual(read.find((v) => v.name === 'fixTries'), { name: 'fixTries', owner: 'hive', type: 'integer', min: 1, default: 3, required: false });
  const docsDelivery = read.find((v) => v.name === 'docsDelivery');
  assert.deepEqual(docsDelivery, { name: 'docsDelivery', owner: 'hive', type: 'list', values: ['none', 'commit', 'push', 'pr'], default: 'commit', required: false }); // #1352
  assert.ok(docsDelivery !== undefined && valueProblem(docsDelivery, 'all') !== undefined && valueProblem(docsDelivery, 'pr') === undefined, 'any other value is a finding');
  assert.equal(read.find((v) => v.name === 'testCommand')?.default, null);
});

test('a broken file defines nothing and is logged by what is wrong; a plugin with no file has no variables and logs nothing (#1262)', async (t) => {
  const dir = await tempDir(t, 'hive-variables-');
  const { log, lines } = fakeLog();
  assert.deepEqual(readHiveVariables(dir, log), []);
  assert.deepEqual(lines, []);
  const cases: [string, RegExp][] = [
    ['workspace: { type: text }\n', /"workspace" is not a variable name/],
    ['a: { type: number }\n', /"a" type must be text, list, boolean or integer/],
    ['a: { type: boolean, default: x }\n', /"a" default must be true or false/],
    ['a: { type: integer }\n', /"a" default must be an integer/],
    ['a: { type: text, required: true, default: x }\n', /"a" is required and has a default/],
    ['- a\n', /must be a mapping of definitions/],
    ['a: { type: text\n', /variables\.yaml/],
  ];
  for (const [text, message] of cases) {
    await writeFile(join(dir, HIVE_VARIABLES_FILE), text);
    lines.length = 0;
    assert.deepEqual(readHiveVariables(dir, log), [], text);
    assert.equal(lines.length, 1, text);
    const line: string = lines[0] ?? '';
    assert.match(line, message);
    assert.ok(!line.includes(dir), 'no path of the disk');
  }
});
