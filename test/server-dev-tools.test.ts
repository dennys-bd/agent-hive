import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { DevTools } from '../src/dev-tools.js';
import { createServer } from '../src/server.js';
import { DEV_TOOLS_PANE_MESSAGE, DEV_TOOLS_UNSUPPORTED_MESSAGE } from '../src/server-dev-tools.js';
import type { DevToolsInfo } from '../src/types.js';
import { fakeLog } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { tempDir } from './temp-dir.js';

// The Developer Tools routes (#937) on a daemon in setup mode: neither needs a live config
const INFO: DevToolsInfo = { supported: true, status: 'notAllowed', app: { id: 'com.example.terminal', name: 'Terminal', isHive: false }, losses: 0 };
const fake = (over: Partial<DevTools> = {}): DevTools => ({ isSupported: true, info: async () => INFO, open: async () => undefined, ...over });

async function start(t: TestContext, devTools?: DevTools): Promise<{ base: string; lines: string[] }> {
  const { log, lines } = fakeLog();
  const server = createServer({ home: await tempDir(t, 'devtools-'), log, secret: SECRET, ...(devTools === undefined ? {} : { devTools }) });
  const port = await server.listen(undefined);
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${port}`, lines };
}
const answer = async (res: Promise<Response>): Promise<[number, unknown]> => {
  const done = await res;
  return [done.status, await done.json()];
};
const open = (base: string, headers: Record<string, string> = { 'x-hive-ui': '1' }): Promise<[number, unknown]> => answer(hiveFetch(`${base}/dev-tools/open`, { method: 'POST', headers }));

test('GET /dev-tools answers what the check says, and not supported without one (#937)', async (t) => {
  const { base } = await start(t, fake());
  assert.deepEqual(await answer(hiveFetch(`${base}/dev-tools`)), [200, INFO]);
  const bare = await start(t);
  assert.deepEqual(await answer(hiveFetch(`${bare.base}/dev-tools`)), [200, { supported: false }]);
});

test('POST /dev-tools/open opens the settings; only the dashboard may ask (#937)', async (t) => {
  let opened = 0;
  const { base } = await start(t, fake({ open: async () => { opened += 1; } }));
  assert.equal((await open(base, {}))[0], 403);
  assert.equal(opened, 0);
  assert.deepEqual(await open(base), [200, { ok: true }]);
  assert.equal(opened, 1);
});

test('POST /dev-tools/open is 404 where the permission does not apply, and 500 with the raw words only in the log when the pane fails (#937)', async (t) => {
  for (const devTools of [undefined, fake({ isSupported: false })]) {
    const { base } = await start(t, devTools);
    assert.deepEqual(await open(base), [404, { error: DEV_TOOLS_UNSUPPORTED_MESSAGE }]);
  }
  const { base, lines } = await start(t, fake({ open: () => Promise.reject(new Error('raw words')) }));
  assert.deepEqual(await open(base), [500, { error: DEV_TOOLS_PANE_MESSAGE }]);
  assert.ok(lines.includes('ERROR dev tools: the settings did not open: raw words'), lines.join('\n'));
});
