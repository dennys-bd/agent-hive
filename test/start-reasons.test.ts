import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { extractedLaunch } from '../src/daemon-appimage.js';
import { acquireLock, lockHelper, releaseLock } from '../src/daemon-files.js';
import { checkHomeAcl } from '../src/home-acl.js';
import { resolvePosixShell } from '../src/posix-shell.js';
import { type Reason, ReasonError } from '../src/reason.js';
import { tempDir } from './temp-dir.js';

const ME = 'S-1-5-21-1-2-3-1001';
const HOME = 'C:\\hive';
const acl = (extra: string) => ({ read: () => ({ sddl: `O:${ME}D:P(A;OICI;FA;;;SY)${extra}`, userSid: ME }) });
const noop = (): void => undefined;

async function reasonFrom(run: () => unknown): Promise<Reason> {
  try {
    await run();
  } catch (err) {
    assert.ok(err instanceof ReasonError, String(err));
    return err.reason;
  }
  return assert.fail('nothing was thrown');
}

test('what refuses a start before the config is read carries its code (#1321)', async () => {
  assert.deepEqual(await reasonFrom(() => resolvePosixShell('win32', { gitExecPath: () => undefined, exists: () => false })), { kind: 'start', key: 'start.problem.gitMissing' });
  assert.deepEqual(await reasonFrom(() => lockHelper('win32', 'x')), { kind: 'start', key: 'start.problem.lockPlatform', values: { platform: 'win32' } });
  assert.deepEqual(await reasonFrom(() => extractedLaunch('/app', '/cache', '..', '/app/node', '/app/run.js')), { kind: 'start', key: 'start.problem.appImageName', values: { name: '..' } });
});

test('a home others can read says who, and the two commands only when there is an account to remove (#1321)', async () => {
  const unread = { read: () => { throw new Error('no\naccess'); } };
  assert.deepEqual(await reasonFrom(() => checkHomeAcl('win32', HOME, unread)), { kind: 'start', key: 'start.problem.homeAclUnread', values: { home: HOME, detail: 'no access' } });
  assert.deepEqual(await reasonFrom(() => checkHomeAcl('win32', HOME, acl('(A;OICI;FR;;;BU)'))), {
    kind: 'start', key: 'start.problem.homeReadableFix',
    values: { home: HOME, readers: 'BU', disown: `icacls "${HOME}" /inheritance:d`, remove: `icacls "${HOME}" /remove *S-1-5-32-545` },
  });
  assert.deepEqual(await reasonFrom(() => checkHomeAcl('win32', HOME, acl('(A;OICI;FR;;;ZZ)'))), { kind: 'start', key: 'start.problem.homeReadable', values: { home: HOME, readers: 'ZZ' } });
});

test('a home another Hive holds names its pid (#1321)', async (t) => {
  const home = await tempDir(t, 'reasons-');
  await acquireLock(home, noop);
  t.after(() => releaseLock(home));
  assert.deepEqual(await reasonFrom(() => acquireLock(home, noop)), { kind: 'start', key: 'start.problem.alreadyRunning', values: { pid: process.pid } });
});

test('a config that is missing or is no JSON carries its code, and keeps its message (#1321)', async (t) => {
  const home = await tempDir(t, 'reasons-');
  assert.deepEqual(await reasonFrom(() => loadConfig(home)), { kind: 'start', key: 'start.problem.configMissing', values: { home } });
  await writeFile(join(home, 'hive.config.json'), '{');
  const found = await reasonFrom(() => loadConfig(home));
  assert.equal(found.key, 'start.problem.configNotJson');
  await assert.rejects(loadConfig(home), { message: `${join(home, 'hive.config.json')}: JSON inválido (${found.values?.detail})` });
});
