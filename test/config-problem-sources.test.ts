import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const SRC = new URL('../../src/', import.meta.url); // this file runs from dist/test/: the sources are two levels up
const VALIDATORS = [
  'accounts-config.ts', 'editor-config.ts', 'fork.ts', 'mcp-settings.ts', 'reviewer-config.ts', 'run-commands.ts', 'shortcuts.ts', 'signals-config.ts', 'task-props.ts',
  'template-declaration.ts',
];
// Not a config value: a task whose workspace is gone, and git's answer to a compare
const ALLOWED = ['throw new Error(noWorkspaceReason(task))', "throw new Error('compare answered no commit counts')"];

test('no validator of the config throws a bare Error: a problem without a code reaches the start failure window untranslated (#1321)', async () => {
  const config = (await readdir(fileURLToPath(SRC))).filter((name) => /^config.*\.ts$/.test(name));
  assert.ok(config.length > 10, 'the config modules are where this test looks');
  for (const name of [...config, ...VALIDATORS]) {
    const lines = (await readFile(new URL(name, SRC), 'utf8')).split('\n');
    const bare = lines.filter((line) => line.includes('new Error(') && !ALLOWED.some((allowed) => line.includes(allowed)));
    assert.deepEqual(bare, [], name);
  }
});
