import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserWindowConstructorOptions } from 'electron';
import { DaemonBootError } from '../src/daemon.js';
import { createStartFailureWindow, type FailureCall } from '../src/start-failure-window.js';
import type { FailureView } from '../src/start-failure-view.js';

const PAGE = new URL('file:///app/start-failure.html');
const URL_OPEN = 'file:///app/start-failure.html?theme=dark&language=pt';
const TIMEOUT = new DaemonBootError('no answer', { outcome: 'timeout', pending: 1 });
const SILENT = new DaemonBootError('died', { outcome: 'exited' });

interface Built { options: BrowserWindowConstructorOptions; calls: string[]; sent: FailureView[]; webContents: object }

// The window over fakes: each built one records what was asked of it, and close or destroy emits closed as Electron's does
function setup({ retry = async () => undefined, load = async () => undefined }: { retry?: () => Promise<void>; load?: () => Promise<void> } = {}) {
  const built: Built[] = [];
  const events: string[] = [];
  const handlers = new Map<string, (event: FailureCall) => unknown>();
  const failure = createStartFailureWindow({
    page: PAGE,
    look: () => ({ theme: 'dark', language: 'pt' }),
    build: (options) => {
      const calls: string[] = [];
      const sent: FailureView[] = [];
      let closed: (() => void) | undefined;
      const end = (how: string) => (): void => { calls.push(how); closed?.(); };
      const webContents = { send: (_channel: string, view: FailureView) => { sent.push(view); }, setWindowOpenHandler: () => undefined, on: () => undefined };
      built.push({ options, calls, sent, webContents });
      return {
        webContents, loadURL: async (url) => { calls.push(`load ${url}`); await load(); }, show: () => { calls.push('show'); }, focus: () => { calls.push('focus'); },
        isMinimized: () => false, restore: () => { calls.push('restore'); }, close: end('close'), destroy: end('destroy'),
        on: (_event, listener) => { closed = listener; },
      };
    },
    handle: (channel, listener) => { handlers.set(channel, listener); },
    guardLinks: (_contents, origin) => { events.push(`guard ${origin}`); },
    readLines: () => ['INFO  boot'],
    retry,
    openFile: async (file) => { events.push(`open ${file}`); return true; },
    showBox: (message) => { events.push(`box ${message}`); },
    onClosed: () => { events.push('closed'); },
    log: { error: (message) => { events.push(`log ${message}`); } },
  });
  const call = (channel: string, event: Partial<FailureCall> = {}): unknown =>
    handlers.get(`startFailure:${channel}`)?.({ sender: built.at(-1)?.webContents, senderFrame: { url: URL_OPEN }, ...event });
  return { failure, built, events, call };
}

test('a failure opens one fixed window on its page, guarded by its own URL; a second one updates it and brings it to the front (#1321)', () => {
  const { failure, built, events, call } = setup();
  assert.equal(failure.isOpen(), false);
  failure.show(TIMEOUT);
  assert.equal(failure.isOpen(), true);
  assert.equal(built[0].options.width, 520);
  assert.deepEqual([built[0].options.resizable, built[0].options.backgroundColor], [false, '#111418']);
  assert.match(String(built[0].options.webPreferences?.preload), /start-failure-preload\.cjs$/);
  assert.deepEqual(built[0].calls, [`load ${URL_OPEN}`]);
  assert.deepEqual(events, [`guard ${URL_OPEN}`]);
  assert.deepEqual(call('view'), { cause: { kind: 'timeout' }, lines: ['INFO  boot'], isRetrying: false });

  failure.show(SILENT);
  assert.equal(built.length, 1);
  assert.deepEqual(built[0].calls.slice(1), ['show', 'focus']);
  assert.deepEqual(built[0].sent, [{ cause: { kind: 'silent' }, lines: ['INFO  boot'], isRetrying: false }]);
});

test('a try is one at a time: it says so, and one that fails shows the new reason (#1321)', async () => {
  let ends: (() => void) | undefined;
  let tries = 0;
  const { failure, built, call } = setup({ retry: () => { tries += 1; return new Promise((resolve) => { ends = resolve; }); } });
  failure.show(TIMEOUT);
  const trying = call('retry');
  await call('retry');
  assert.equal(tries, 1);
  assert.deepEqual(built[0].sent.map((view) => view.isRetrying), [true]);
  failure.show(SILENT); // what reportError does before the try settles
  ends?.();
  await trying;
  assert.deepEqual(built[0].sent.map((view) => [view.cause.kind, view.isRetrying]), [['timeout', true], ['silent', false]]);
});

test('a try that ends with another error, shown in a box, frees the button (#1321)', async () => {
  const { failure, built, call } = setup();
  failure.show(TIMEOUT);
  await call('retry');
  assert.deepEqual(built[0].sent.map((view) => view.isRetrying), [true, false]);
});

test('closing calls back once, and the next failure opens a new window (#1321)', async () => {
  const { failure, built, events, call } = setup();
  failure.show(TIMEOUT);
  failure.close();
  failure.close();
  assert.equal(failure.isOpen(), false);
  assert.equal(events.filter((event) => event === 'closed').length, 1);
  failure.show(TIMEOUT);
  assert.equal(built.length, 2);
  await call('close');
  assert.equal(failure.isOpen(), false);
});

test('the files open by name, and a sender that is not this page is refused (#1321)', async () => {
  const { failure, events, call } = setup();
  assert.throws(() => call('view'), /refused/, 'no window open');
  failure.show(TIMEOUT);
  assert.equal(await call('openLog'), true);
  assert.equal(await call('openConfig'), true);
  assert.deepEqual(events.slice(1), ['open log', 'open config']);
  for (const other of [{ sender: {} }, { senderFrame: null }, { senderFrame: { url: 'https://a.co' } }]) assert.throws(() => call('openLog', other), /refused/);
});

test('a page that does not load falls back to the box, logged, and the window goes (#1321)', async () => {
  const { failure, built, events } = setup({ load: async () => { throw new Error('ERR_FILE_NOT_FOUND'); } });
  failure.show(TIMEOUT);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events.slice(1), ['log start failure window: ERR_FILE_NOT_FOUND', 'box no answer', 'closed']);
  assert.equal(built[0].calls.at(-1), 'destroy');
  assert.equal(failure.isOpen(), false);
});
