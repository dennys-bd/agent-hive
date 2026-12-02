import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IpcMainInvokeEvent } from 'electron';
import { createRunHiveWindows, registerRunHiveIpc, RUN_HIVE_CHANNEL, type RunWindow, runPortOf } from '../src/run-hive-window.js';
import type { CookieJar } from '../src/viewer-auth.js';
import type { SenderWindow, WindowSender } from '../src/window-ipc.js';

// The run windows of #1084 over fakes: a session's host-only cookies of 127.0.0.1 (a cookie ignores the port, so every one answers every
// port's URL, as Electron's get({ url }) does), and a window builder that records each call of each window it built

const RUN = 47321;
const OTHER_RUN = 47322;
const MAIN = 47000;

function fakeJar(): { jar: CookieJar; cookies: Map<string, string>; removed: string[] } {
  const cookies = new Map<string, string>();
  const removed: string[] = [];
  const jar: CookieJar = {
    get: async () => [...cookies].map(([name, value]) => ({ name, value, domain: '127.0.0.1' })),
    remove: async (url, name) => {
      removed.push(`${name} ${url}`);
      cookies.delete(name);
    },
    set: async (details) => {
      cookies.set(details.name, details.value);
    },
  };
  return { jar, cookies, removed };
}

interface Built { port: number; calls: string[]; close(): void }

function fakeBuilder(failLoad = false): { build: (port: number) => RunWindow; built: Built[] } {
  const built: Built[] = [];
  const build = (port: number): RunWindow => {
    const calls: string[] = [];
    let closed: (() => void) | undefined;
    const close = (): void => closed?.();
    built.push({ port, calls, close });
    return {
      focus: () => { calls.push('focus'); },
      reload: () => { calls.push('reload'); },
      load: async (url) => {
        calls.push(`load ${url}`);
        if (!failLoad) return;
        close(); // the real load destroys the window it could not load, which emits closed
        throw new Error('load failed');
      },
      onClosed: (listener) => { closed = listener; },
      setSecret: async (secret) => { calls.push(`secret ${secret}`); },
    };
  };
  return { build, built };
}

const quietLog = { error: () => undefined };

test('open refuses a port the session holds no cookie for: no window, nothing to show (#1084)', async () => {
  const { jar, cookies } = fakeJar();
  const { build, built } = fakeBuilder();
  const windows = createRunHiveWindows({ build, jar: () => jar, log: quietLog });
  cookies.set(`hive_secret_${OTHER_RUN}`, 'a'); // another port's cookie answers this URL too, and must not count
  await assert.rejects(windows.open(RUN));
  assert.equal(built.length, 0);
  assert.deepEqual(windows.ports(), []);
});

test('open builds one window per run port, loads the run\'s page and focuses it; a repeat only focuses (#1084)', async () => {
  const { jar, cookies } = fakeJar();
  const { build, built } = fakeBuilder();
  const windows = createRunHiveWindows({ build, jar: () => jar, log: quietLog });
  cookies.set(`hive_secret_${RUN}`, 'a');
  cookies.set(`hive_secret_${OTHER_RUN}`, 'b');
  await windows.open(RUN);
  await windows.open(RUN);
  await windows.open(OTHER_RUN);
  assert.deepEqual(built.map(({ port }) => port), [RUN, OTHER_RUN]);
  assert.deepEqual(built[0].calls, ['secret a', `load http://127.0.0.1:${RUN}/`, 'focus', 'focus'], 'the cookie is in the window\'s own session before the page loads');
  assert.deepEqual(windows.ports(), [RUN, OTHER_RUN]);
});

test('open reloads an open window when its port\'s cookie changed (a frozen daemon booted again), and only then (#1084)', async () => {
  const { jar, cookies } = fakeJar();
  const { build, built } = fakeBuilder();
  const windows = createRunHiveWindows({ build, jar: () => jar, log: quietLog });
  cookies.set(`hive_secret_${RUN}`, 'a');
  await windows.open(RUN);
  cookies.set(`hive_secret_${RUN}`, 'b');
  await windows.open(RUN);
  await windows.open(RUN);
  assert.deepEqual(built[0].calls, ['secret a', `load http://127.0.0.1:${RUN}/`, 'focus', 'secret b', 'reload', 'focus', 'focus']);
});

test('two opens of one port at once build one window: a double click on abrir never orphans one (#1084)', async () => {
  const { jar, cookies } = fakeJar();
  const { build, built } = fakeBuilder();
  const windows = createRunHiveWindows({ build, jar: () => jar, log: quietLog });
  cookies.set(`hive_secret_${RUN}`, 'a');
  await Promise.all([windows.open(RUN), windows.open(RUN)]);
  assert.equal(built.length, 1);
});

test('a run window\'s close removes its port\'s cookie and the port; the next open builds a new window (#1084)', async () => {
  const { jar, cookies, removed } = fakeJar();
  const { build, built } = fakeBuilder();
  const windows = createRunHiveWindows({ build, jar: () => jar, log: quietLog });
  cookies.set(`hive_secret_${RUN}`, 'a');
  await windows.open(RUN);
  built[0].close();
  await new Promise((resolve) => setImmediate(resolve)); // the removal is not awaited by the close
  assert.deepEqual(windows.ports(), []);
  assert.deepEqual(removed, [`hive_secret_${RUN} http://127.0.0.1:${RUN}`]);
  cookies.set(`hive_secret_${RUN}`, 'b'); // abrir again: the route set it again
  await windows.open(RUN);
  assert.equal(built.length, 2);
});

test('a page that fails to load rejects the open and leaves neither the window nor its cookie (#1084)', async () => {
  const { jar, cookies, removed } = fakeJar();
  const { build } = fakeBuilder(true);
  const windows = createRunHiveWindows({ build, jar: () => jar, log: quietLog });
  cookies.set(`hive_secret_${RUN}`, 'a');
  await assert.rejects(windows.open(RUN), /load failed/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(windows.ports(), []);
  assert.deepEqual(removed, [`hive_secret_${RUN} http://127.0.0.1:${RUN}`]);
});

test('runPortOf takes only an integer port in 1-65535 that is not a main window\'s (#1084)', () => {
  assert.equal(runPortOf(RUN, [MAIN]), RUN);
  for (const port of [0, 65_536, 1.5, -1, '47321', null, undefined, Number.NaN]) assert.throws(() => runPortOf(port, [MAIN]), `${String(port)}`);
  assert.throws(() => runPortOf(MAIN, [MAIN]), 'a main window\'s port is never a run\'s');
});

test('run-hive:open opens only for a main window\'s page or its detached windows\', and only a run\'s port (#1084)', async () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const opened: number[] = [];
  const mainSender = {};
  const senderWindow: SenderWindow = (event) => {
    if (event.sender !== mainSender) throw new Error('janela não encontrada');
    return {} as unknown as WindowSender;
  };
  registerRunHiveIpc({
    handle: (channel, listener) => { handlers.set(channel, listener); },
    senderWindow,
    mainPorts: () => [MAIN],
    open: async (port) => { opened.push(port); },
  });
  const event = (sender: unknown): IpcMainInvokeEvent => ({ sender, senderFrame: { url: `http://127.0.0.1:${MAIN}/` } }) as unknown as IpcMainInvokeEvent;
  const invoke = async (sender: unknown, port: unknown): Promise<unknown> => {
    const handler = handlers.get(RUN_HIVE_CHANNEL);
    assert.ok(handler, `no handler for ${RUN_HIVE_CHANNEL}`);
    return handler(event(sender), port);
  };
  await invoke(mainSender, RUN);
  await assert.rejects(invoke({}, RUN), /janela não encontrada/, 'a run window\'s page, or any other, cannot open one');
  await assert.rejects(invoke(mainSender, MAIN));
  await assert.rejects(invoke(mainSender, 0));
  await assert.rejects(invoke(mainSender, 1.5));
  assert.deepEqual(opened, [RUN]);
});
