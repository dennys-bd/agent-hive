import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import {
  ADD_TIMEOUT_MS, type ClaudeAdd, createClaudeAdd, CURSOR_ANSWER, LINK_POLL_MS, localClaudePlace, nameRefusal, SETUP_TOKEN_COLS, SETUP_TOKEN_ROWS, setupTokenEnv, tokenFrom, trimmedName, type ClaudeLoginPlace, urlFrom,
} from '../src/claude-account.js';
import { plainScreen } from '../src/screen-text.js';
import { type ClaudeCredential, credentialsPath, readCredentials, saveClaudeCredential } from '../src/credentials.js';
import { MachineError } from '../src/machine.js';
import { NO_PTY } from '../src/pty-host.js';
import type { ClaudeAddStatus } from '../src/types.js';
import { fakeLog, type FakePty, fakePtys } from './fakes.js';
import { assertMode } from './posix-only.js';
import { tempDir } from './temp-dir.js';

// Obviously fake and built here, so no fixture holds a token-shaped literal: 13 + 95 = 108 characters, the length the CLI prints
const TOKEN = `sk-ant-oat01-${'x'.repeat(95)}`;
const SIGN_IN_URL = 'https://claude.ai/oauth/authorize?code=true&client_id=fake-955';
const SAVED = "Store this token securely. You won't be able to see it again.";

interface Harness { add: ClaudeAdd; ptys: FakePty[]; lines: string[]; env: NodeJS.ProcessEnv; saves: Promise<void>[] }

// One add over a temp config home; every store it asks for lands in `saves`, so a test can await the one in flight. place: where the login
// runs; absent, this computer with a fake pty
async function harness(t: TestContext, save?: (name: string, cred: ClaudeCredential) => Promise<void>, place?: () => Promise<ClaudeLoginPlace | undefined>): Promise<Harness> {
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'claude-add-') };
  const { log, lines } = fakeLog();
  const { spawnPty, ptys } = fakePtys();
  const saves: Promise<void>[] = [];
  const store = save ?? ((name: string, cred: ClaudeCredential) => saveClaudeCredential(name, cred, env));
  const local = { spawnPty, command: () => 'claude-test', env: () => ({ LANG: 'C' }), cwd: env.XDG_CONFIG_HOME };
  const add = createClaudeAdd({
    place: place ?? (async () => localClaudePlace(local)), log,
    save: (name, cred) => {
      const done = store(name, cred);
      saves.push(done);
      return done;
    },
  });
  t.after(() => add.close());
  return { add, ptys, lines, env, saves };
}

// The place is answered and the pty spawned in the microtasks after start(): one turn of the loop is past them all
async function spawned(h: Harness, count = 1): Promise<void> {
  await turn();
  assert.equal(h.ptys.length, count);
}

// A place in a distro over fake ptys: what the add asked of it, in order
interface RemotePlace { place: ClaudeLoginPlace; ptys: FakePty[]; asked: string[] }
function remotePlace(over: Partial<ClaudeLoginPlace> = {}): RemotePlace {
  const { spawnPty, ptys } = fakePtys();
  const asked: string[] = [];
  const place: ClaudeLoginPlace = {
    machine: 'wsl:A', prepare: async () => { asked.push('prepare'); }, spawn: () => spawnPty('wsl.exe', [], { cwd: '.', env: {}, cols: 1, rows: 1 }),
    link: async () => undefined, clear: async () => { asked.push('clear'); }, ...over,
  };
  return { place, ptys, asked };
}

// Names are not secrets; the token, the URL and the screen may hold what the CLI printed
function assertClean(h: Harness): void {
  for (const line of h.lines) {
    assert.ok(!line.includes('sk-ant-oat01-'), line);
    assert.ok(!line.includes('https://'), line);
    assert.ok(!line.includes('Store this token'), line);
  }
}

test('plainScreen turns every escape, \\r and \\n into a space, never deleting one (#955)', () => {
  assert.equal(plainScreen('a\x1b[1mb\x1b]8;;https://e.test\x07c\r\nd\x1b(Be'), 'a b c  d e');
});

test('tokenFrom answers the first run of at least 80 characters a boundary ends, and nothing while the run ends the buffer (#955)', () => {
  assert.equal(tokenFrom(plainScreen(`token: ${TOKEN}`)), undefined, 'a run that touches the end may still be arriving');
  assert.equal(tokenFrom(plainScreen(`token: ${TOKEN}\r\n`)), TOKEN);
  assert.equal(tokenFrom(plainScreen(`${TOKEN}\x1b[0m`)), TOKEN);
  assert.equal(tokenFrom(`sk-ant-oat01-short ${TOKEN} `), TOKEN, 'a run under 80 characters is no token');
  const mixed = `sk-ant-oat01-${'aZ9_-'.repeat(19)}`;
  assert.equal(tokenFrom(`${mixed} `), mixed);
  assert.equal(tokenFrom(`sk-ant-api03-${'x'.repeat(95)} `), undefined, 'only an OAuth token');
});

test('urlFrom answers the first https run up to a boundary (#955)', () => {
  assert.equal(urlFrom(plainScreen(`open ${SIGN_IN_URL}\r\n`)), SIGN_IN_URL);
  assert.equal(urlFrom(plainScreen(`open ${SIGN_IN_URL}`)), undefined);
  assert.equal(urlFrom('http://plain.test '), undefined);
});

test('a name is trimmed, and refused empty, over 40 characters, as add in any case or equal to a stored one in another case (#955)', () => {
  for (const raw of ['', '   ', 42, undefined, null]) assert.equal(nameRefusal(raw, []), 'name-empty', String(raw));
  assert.equal(nameRefusal('x'.repeat(41), []), 'name-too-long');
  assert.equal(nameRefusal(` ${'x'.repeat(40)} `, []), undefined, 'trimmed before it is measured');
  assert.equal(nameRefusal('ANA', ['ana']), 'name-taken');
  for (const raw of ['add', 'Add', ' ADD ']) assert.equal(nameRefusal(raw, []), 'name-taken', raw);
  assert.equal(nameRefusal('ana / work', ['bob']), undefined, 'any character');
  assert.equal(trimmedName('  ana '), 'ana');
  assert.equal(trimmedName(7), '');
});

test('a sign-in URL then a token split across two chunks: pending with the URL, then connected, the token stored at 0600 (#955)', async (t) => {
  const h = await harness(t);
  const seen: ClaudeAddStatus[] = [];
  const started = h.add.start('ana');
  assert.deepEqual(started, { state: 'pending', name: 'ana' });
  await spawned(h);
  const [pty] = h.ptys;
  assert.equal(pty.file, 'claude-test');
  assert.deepEqual(pty.args, ['setup-token']);
  assert.deepEqual([pty.options.cols, pty.options.rows], [SETUP_TOKEN_COLS, SETUP_TOKEN_ROWS]);
  assert.deepEqual([SETUP_TOKEN_COLS, SETUP_TOKEN_ROWS], [512, 50]);
  assert.deepEqual(pty.options.env, { LANG: 'C' });
  assert.equal(pty.options.cwd, h.env.XDG_CONFIG_HOME);
  pty.emit(`\x1b[2J\x1b[1;1HBrowser didn't open? Use the url below to sign in:\r\n\r\n${SIGN_IN_URL}\r\n\r\n`);
  seen.push(h.add.status());
  assert.deepEqual(h.add.status(), { state: 'pending', name: 'ana', url: SIGN_IN_URL });
  pty.emit(`\x1b[32m${TOKEN.slice(0, 60)}`);
  seen.push(h.add.status());
  assert.equal(h.add.status().state, 'pending', 'the run ends the buffer: more of it may come');
  assert.equal(pty.killed, 0);
  pty.emit(`${TOKEN.slice(60)}\x1b[39m\r\n\r\n${SAVED}\r\n`);
  assert.equal(pty.killed, 1, 'nothing more is wanted from the CLI once the token is read');
  await h.saves[0];
  seen.push(h.add.status());
  assert.deepEqual(h.add.status(), { state: 'connected', name: 'ana' });
  assert.deepEqual((await readCredentials(h.env)).claude, { ana: { token: TOKEN } });
  await assertMode(t, credentialsPath(h.env), 0o600);
  for (const status of [started, ...seen]) assert.ok(!JSON.stringify(status).includes('sk-ant-oat01-'), 'no status holds the token');
  assert.ok(h.lines.includes('INFO claude account add started: ana'), h.lines.join('\n'));
  assert.ok(h.lines.includes('INFO claude account add connected: ana'), h.lines.join('\n'));
  assertClean(h);
});

test('the cursor query is answered with row 1, column 1, so the CLI draws (#955)', async (t) => {
  const h = await harness(t);
  h.add.start('ana');
  await spawned(h);
  h.ptys[0].emit('\x1b[6n');
  assert.deepEqual(h.ptys[0].written, [CURSOR_ANSWER]);
  assert.equal(CURSOR_ANSWER, '\x1b[1;1R');
});

test('a second start while one is pending answers undefined and the first goes on (#955)', async (t) => {
  const h = await harness(t);
  h.add.start('ana');
  await spawned(h);
  assert.equal(h.add.start('bob'), undefined);
  assert.equal(h.ptys.length, 1);
  assert.equal(h.ptys[0].killed, 0);
  assert.deepEqual(h.add.status(), { state: 'pending', name: 'ana' });
});

test('cancel kills the pty, stores nothing and answers cancelled; a late token or exit changes nothing (#955)', async (t) => {
  const h = await harness(t);
  h.add.start('ana');
  await spawned(h);
  const [pty] = h.ptys;
  h.add.cancel();
  assert.equal(pty.killed, 1);
  assert.deepEqual(h.add.status(), { state: 'cancelled', name: 'ana' });
  pty.emit(`${TOKEN}\r\n`);
  pty.exit(0);
  h.add.cancel(); // nothing pending: no change
  assert.deepEqual(h.add.status(), { state: 'cancelled', name: 'ana' });
  assert.equal(h.saves.length, 0);
  assert.deepEqual(await readCredentials(h.env), {});
  assert.ok(h.lines.includes('INFO claude account add cancelled: ana'), h.lines.join('\n'));
  assertClean(h);
});

test('an exit without a token answers failed exited with its code in the log, and the next add starts afresh (#955)', async (t) => {
  const h = await harness(t);
  h.add.start('ana');
  await spawned(h);
  h.ptys[0].exit(1);
  assert.deepEqual(h.add.status(), { state: 'failed', name: 'ana', reason: 'exited' });
  assert.ok(h.lines.includes('WARN claude account add failed: ana (exited 1)'), h.lines.join('\n'));
  assert.deepEqual(h.add.start('bob'), { state: 'pending', name: 'bob' });
  await spawned(h, 2);
  assertClean(h);
});

test('10 minutes without a token kill the pty and answer failed timeout (#955)', async (t) => {
  const h = await harness(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  h.add.start('ana');
  await spawned(h);
  t.mock.timers.tick(ADD_TIMEOUT_MS - 1);
  assert.equal(h.add.status().state, 'pending');
  t.mock.timers.tick(1);
  assert.equal(h.ptys[0].killed, 1);
  assert.deepEqual(h.add.status(), { state: 'failed', name: 'ana', reason: 'timeout' });
  assert.equal(ADD_TIMEOUT_MS, 600_000);
  assert.ok(h.lines.includes('WARN claude account add failed: ana (timeout)'), h.lines.join('\n'));
});

test('a store that fails answers failed store and logs the error, never the token (#955)', async (t) => {
  const h = await harness(t, () => Promise.reject(new Error('disk full')));
  h.add.start('ana');
  await spawned(h);
  h.ptys[0].emit(`${TOKEN}\r\n`);
  await h.saves[0].catch(() => undefined);
  assert.deepEqual(h.add.status(), { state: 'failed', name: 'ana', reason: 'store' });
  assert.ok(h.lines.includes('ERROR claude account ana not stored: disk full'), h.lines.join('\n'));
  assert.ok(h.lines.includes('WARN claude account add failed: ana (store)'), h.lines.join('\n'));
  assertClean(h);
});

test('a spawn that throws ends the add as failed exited (#955)', async () => {
  const { log, lines } = fakeLog();
  const add = createClaudeAdd({ place: async () => localClaudePlace({ spawnPty: NO_PTY, command: () => 'claude', env: () => ({}), cwd: '.' }), log, save: async () => undefined });
  assert.deepEqual(add.start('ana'), { state: 'pending', name: 'ana' });
  await turn();
  assert.deepEqual(add.status(), { state: 'failed', name: 'ana', reason: 'exited' });
  assert.ok(lines.includes('WARN claude account add failed: ana (exited, spawn: no pty in this process)'), lines.join('\n'));
});

test('close kills a pending add (#955)', async (t) => {
  const h = await harness(t);
  h.add.start('ana');
  await spawned(h);
  h.add.close();
  assert.equal(h.ptys[0].killed, 1);
});

test('setupTokenEnv drops the Claude credentials the daemon may carry and keeps the rest (#955)', () => {
  const env = setupTokenEnv({ PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'x', ANTHROPIC_API_KEY: 'y', HOME: '/h' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h' });
});

test('each add reads the command and the env of now: a claude installed since the boot is the one that runs (#1337)', async () => {
  const { log } = fakeLog();
  const seen: unknown[] = [];
  let found = 'claude';
  const place = localClaudePlace({
    spawnPty: (file, _args, options) => {
      seen.push([file, options.env]);
      throw new Error('not here');
    },
    command: () => found, env: () => ({ PATH: found }), cwd: '.',
  });
  const add = createClaudeAdd({ place: async () => place, log, save: async () => undefined });
  add.start('ana');
  await turn();
  found = 'C:\\new\\claude.exe';
  add.start('ana');
  await turn();
  assert.deepEqual(seen, [['claude', { PATH: 'claude' }], ['C:\\new\\claude.exe', { PATH: 'C:\\new\\claude.exe' }]]);
});

test('an add is pending while its machine is picked: a second start is refused, and a cancel, a timeout or a close starts nothing (#1335)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ends: [string, (add: ClaudeAdd) => void][] = [
    ['cancelled', (add) => add.cancel()], ['failed', () => t.mock.timers.tick(ADD_TIMEOUT_MS)], ['idle', (add) => add.close()],
  ];
  for (const [state, end] of ends) {
    const remote = remotePlace();
    let answer: (place: ClaudeLoginPlace) => void = () => undefined;
    const h = await harness(t, undefined, () => new Promise((resolve) => { answer = resolve; }));
    assert.deepEqual(h.add.start('ana'), { state: 'pending', name: 'ana' });
    assert.equal(h.add.start('bob'), undefined);
    await turn();
    end(h.add);
    answer(remote.place);
    await turn();
    assert.deepEqual([h.add.status().state, remote.ptys.length, remote.asked], [state, 0, []]);
  }
});

test('no machine with claude ends the add as failed missing; a pick that throws as failed exited (#1335)', async (t) => {
  const none = await harness(t, undefined, async () => undefined);
  none.add.start('ana');
  await turn();
  assert.deepEqual(none.add.status(), { state: 'failed', name: 'ana', reason: 'missing' });
  assert.ok(none.lines.includes('WARN claude account add failed: ana (missing)'), none.lines.join('\n'));
  const thrown = await harness(t, undefined, async () => { throw new Error('boom'); });
  thrown.add.start('ana');
  await turn();
  assert.deepEqual(thrown.add.status(), { state: 'failed', name: 'ana', reason: 'exited' });
});

test('with a link of its own the place\'s is answered, and the one on the screen never is (#1335)', async (t) => {
  let link: string | undefined;
  let polls = 0;
  const remote = remotePlace({ link: async () => { polls += 1; return link; } });
  const h = await harness(t, undefined, async () => remote.place);
  h.add.start('ana');
  await turn();
  remote.ptys[0].emit(`Browser didn't open? Use the URL below ${SIGN_IN_URL}\r\n`);
  assert.deepEqual(h.add.status(), { state: 'pending', name: 'ana' }, 'it ends in a code the card has no place for');
  link = 'https://claude.test/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcallback';
  while (h.add.status().state === 'pending' && !('url' in h.add.status())) await turn();
  assert.deepEqual(h.add.status(), { state: 'pending', name: 'ana', url: link });
  assert.ok(h.lines.includes('INFO claude account add: ana on wsl:A'), h.lines.join('\n'));
  h.add.cancel();
  link = undefined;
  h.add.start('bob');
  await turn();
  h.add.cancel(); // while its link is still awaited
  const seen = polls;
  await new Promise((resolve) => setTimeout(resolve, LINK_POLL_MS + 100));
  assert.equal(polls, seen, 'the polling stops with the add');
  assertClean(h);
});

test('a machine that goes away while its link is awaited ends the add and kills the pty (#1335)', async (t) => {
  const remote = remotePlace({ link: async () => { throw new MachineError('machine wsl:A is unavailable: link_closed', { code: MachineError.UNAVAILABLE }); } });
  const h = await harness(t, undefined, async () => remote.place);
  h.add.start('ana');
  await turn();
  assert.deepEqual([h.add.status(), remote.ptys[0].killed], [{ state: 'failed', name: 'ana', reason: 'exited' }, 1]);
});

test('the place is cleared once at every end, and never before it is prepared (#1335)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ends: [string, (h: Harness, pty: FakePty) => void][] = [
    ['connected', (_h, pty) => pty.emit(`${TOKEN}\r\n`)], ['failed', (_h, pty) => pty.exit(1)], ['cancelled', (h) => h.add.cancel()], ['idle', (h) => h.add.close()],
    ['failed', () => t.mock.timers.tick(ADD_TIMEOUT_MS)],
  ];
  for (const [state, end] of ends) {
    const remote = remotePlace();
    const h = await harness(t, async () => undefined, async () => remote.place);
    h.add.start('ana');
    await turn();
    end(h, remote.ptys[0]);
    await turn();
    h.add.close();
    await turn();
    assert.deepEqual([h.add.status().state, remote.asked], [state, ['prepare', 'clear']]);
  }
  let prepared: () => void = () => undefined;
  const slow = remotePlace({ prepare: () => new Promise((resolve) => { prepared = resolve; }) });
  const h = await harness(t, undefined, async () => slow.place);
  h.add.start('ana');
  await turn();
  h.add.cancel();
  await turn();
  assert.deepEqual(slow.asked, [], 'the folder may not be there yet');
  prepared();
  await turn();
  assert.deepEqual([slow.asked, slow.ptys.length], [['clear'], 0]);
});
