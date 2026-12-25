import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BOOT_ERROR_FILE, takeBootError, writeBootError } from '../src/daemon-boot-error.js';
import { MESSAGE_MAX } from '../src/log.js';
import { configError, problem } from '../src/reason.js';
import { assertMode } from './posix-only.js';
import { tempDir } from './temp-dir.js';

test('a boot\'s record is taken once, by the pid that wrote it, with its message and its reason (#1321)', async (t) => {
  const home = await tempDir(t, 'boot-error-');
  const err = configError(problem('required', { field: 'comb' }));
  writeBootError(home, err);
  await assertMode(t, join(home, BOOT_ERROR_FILE), 0o600);
  assert.equal(takeBootError(home, process.pid + 1), undefined, 'another start\'s record is not this one\'s');
  assert.equal(takeBootError(home, undefined), undefined);
  assert.deepEqual(takeBootError(home, process.pid), { message: err.message, reason: err.reason });
  assert.equal(existsSync(join(home, BOOT_ERROR_FILE)), false, 'removed once read');
  assert.equal(takeBootError(home, process.pid), undefined);
});

test('an error with no code leaves its message alone, cut as the log cuts it (#1321)', async (t) => {
  const home = await tempDir(t, 'boot-error-');
  writeBootError(home, new Error('x'.repeat(MESSAGE_MAX + 1)));
  assert.deepEqual(takeBootError(home, process.pid), { message: 'x'.repeat(MESSAGE_MAX) });
});

test('a record that is no JSON, has another shape or names an unknown key answers nothing (#1321)', async (t) => {
  const home = await tempDir(t, 'boot-error-');
  const { pid } = process;
  const records = ['{', 'null', '[]', JSON.stringify({ pid }), JSON.stringify({ pid: String(pid), message: 'm' }), JSON.stringify({ pid, message: 'm', reason: { kind: 'config', key: 'toString' } })];
  for (const record of records) {
    await writeFile(join(home, BOOT_ERROR_FILE), record);
    assert.equal(takeBootError(home, pid), undefined, record);
  }
});

test('a home that cannot be written leaves no record and does not throw (#1321)', async (t) => {
  const missing = join(await tempDir(t, 'boot-error-'), 'missing');
  assert.doesNotThrow(() => writeBootError(missing, new Error('x')));
  assert.equal(takeBootError(missing, process.pid), undefined);
});
