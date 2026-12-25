import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';
import type * as FetchDrawio from '../scripts/fetch-drawio.mjs';
import { tempDir } from './temp-dir.js';

// .mjs files are not copied to dist/: this file, run from dist/test/, climbs back to the repo's scripts/ (#624)
const { DRAWIO_PIN, PRUNED, drawioCacheDir, fetchDrawio, prunedEntries, readZip }: typeof FetchDrawio = await import(new URL('../../scripts/fetch-drawio.mjs', import.meta.url).href);

type Field = readonly [at: number, width: 2 | 4, value: number];
interface Entry { name: string; data?: string; method?: number; crc?: number; flags?: number }

const KEPT: Readonly<Record<string, string>> = {
  'index.html': '<!doctype html><title>draw.io</title>', 'js/app.min.js': 'var app = 1;\n', 'styles/grapheditor.css': '.geEditor {}\n',
};
const PRUNED_NAMES = ['WEB-INF/web.xml', 'META-INF/MANIFEST.MF', 'templates/basic/flow.xml'];

// A zip header: its fixed size and its fields, every other byte zero
function header(size: number, fields: readonly Field[]): Buffer {
  const bytes = Buffer.alloc(size);
  for (const [at, width, value] of fields) {
    if (width === 2) bytes.writeUInt16LE(value, at);
    else bytes.writeUInt32LE(value, at);
  }
  return bytes;
}

// A war built in the test: stored (0) or deflated (8) entries, their local headers, the central directory and its end record. A central
// header's shared fields sit two bytes after the local header's
function zipOf(entries: readonly Entry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data = '', method = 8, flags = 0, crc } of entries) {
    const raw = Buffer.from(data);
    const packed = method === 8 ? deflateRawSync(raw) : raw;
    const path = Buffer.from(name);
    const shared: Field[] = [[6, 2, flags], [8, 2, method], [14, 4, crc ?? crc32(raw)], [18, 4, packed.length], [22, 4, raw.length], [26, 2, path.length]];
    parts.push(header(30, [[0, 4, 0x04034b50], ...shared]), path, packed);
    central.push(header(46, [[0, 4, 0x02014b50], ...shared.map(([at, width, value]): Field => [at + 2, width, value]), [42, 4, offset]]), path);
    offset += 30 + path.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = header(22, [[0, 4, 0x06054b50], [8, 2, entries.length], [10, 2, entries.length], [12, 4, directory.length], [16, 4, offset]]);
  return Buffer.concat([...parts, directory, end]);
}

const warOf = (extra: readonly Entry[] = []): Buffer => zipOf([
  { name: 'index.html', data: KEPT['index.html'], method: 0 },
  { name: 'js/', method: 0 },
  { name: 'js/app.min.js', data: KEPT['js/app.min.js'] },
  { name: 'styles/grapheditor.css', data: KEPT['styles/grapheditor.css'] },
  ...PRUNED_NAMES.map((name) => ({ name, data: 'pruned\n' })),
  ...extra,
]);
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const pinOf = (war: Buffer, version = '0.0.1'): FetchDrawio.DrawioPin => ({ version, url: `https://example.invalid/v${version}/draw.war`, sha256: sha256(war) });

function served(war: Buffer): { download: (url: string) => Promise<Buffer>; asked: string[] } {
  const asked: string[] = [];
  return { asked, download: async (url) => { asked.push(url); return war; } };
}

const vendor = (root: string, name: string): string => join(root, 'vendor', name);
// never the user's real cache
const cacheDir = (t: TestContext): Promise<string> => tempDir(t, 'drawio-cache-');
const entryOf = (cache: string, pin: FetchDrawio.DrawioPin): string => join(cache, `${pin.version}-${pin.sha256}.war`);
const installed = (root: string): boolean => existsSync(join(vendor(root, 'drawio'), 'index.html'));

test('the pin is v32.6.10\'s release asset with a recorded SHA-256, and the prune drops the servlet\'s files and the templates (#955)', () => {
  assert.equal(DRAWIO_PIN.version, '32.6.10');
  assert.equal(DRAWIO_PIN.url, 'https://github.com/jgraph/drawio/releases/download/v32.6.10/draw.war');
  assert.match(DRAWIO_PIN.sha256, /^[0-9a-f]{64}$/, 'the value Task 1 recorded, not a placeholder');
  for (const prefix of ['WEB-INF/', 'META-INF/', 'templates/']) assert.ok(PRUNED.includes(prefix), prefix);
});

test('a war matching the pin unpacks its kept entries, stored and deflated, into vendor/drawio/ with the stamp, and none of the pruned prefixes (#955)', async (t) => {
  const root = await tempDir(t, 'drawio-');
  const cache = await cacheDir(t);
  const war = warOf();
  const pin = pinOf(war);
  const { download, asked } = served(war);
  await fetchDrawio({ root, env: {}, cache, download, pin });
  assert.deepEqual(asked, [pin.url]);
  for (const [name, text] of Object.entries(KEPT)) assert.equal(readFileSync(join(vendor(root, 'drawio'), name), 'utf8'), text, name);
  assert.equal(readFileSync(join(vendor(root, 'drawio'), '.hive-drawio'), 'utf8'), `${pin.version} ${pin.sha256}`);
  for (const top of ['WEB-INF', 'META-INF', 'templates']) assert.equal(existsSync(join(vendor(root, 'drawio'), top)), false, top);
  assert.equal(existsSync(vendor(root, 'drawio.tmp')), false);
});

test('a second run with the same pin downloads nothing; a new pin replaces the whole folder (#955)', async (t) => {
  const root = await tempDir(t, 'drawio-');
  const cache = await cacheDir(t);
  const first = warOf([{ name: 'js/old.js', data: 'old\n' }]);
  await fetchDrawio({ root, env: {}, cache, download: served(first).download, pin: pinOf(first) });
  const again = served(first);
  await fetchDrawio({ root, env: {}, cache, download: again.download, pin: pinOf(first) });
  assert.deepEqual(again.asked, []);
  const next = warOf();
  const bumped = served(next);
  await fetchDrawio({ root, env: {}, cache, download: bumped.download, pin: pinOf(next, '0.0.2') });
  assert.equal(bumped.asked.length, 1);
  assert.equal(existsSync(join(vendor(root, 'drawio'), 'js', 'old.js')), false, 'nothing of the old install survives');
  assert.match(readFileSync(join(vendor(root, 'drawio'), '.hive-drawio'), 'utf8'), /^0\.0\.2 /);
});

test('a war with another SHA-256 throws naming draw.war, and neither vendor/drawio/ nor vendor/drawio.tmp/ exists (#955)', async (t) => {
  const root = await tempDir(t, 'drawio-');
  const cache = await cacheDir(t);
  const war = warOf();
  const pin = { ...pinOf(war), sha256: '0'.repeat(64) };
  await assert.rejects(fetchDrawio({ root, env: {}, cache, download: served(war).download, pin }), /^Error: draw\.war: SHA-256 [0-9a-f]{64} does not match the pinned 0{64}$/);
  assert.equal(existsSync(vendor(root, 'drawio')), false);
  assert.equal(existsSync(vendor(root, 'drawio.tmp')), false);
});

test('an absolute, drive-letter, backslashed or .. entry name throws before anything is written (#955)', async (t) => {
  for (const name of ['../x', '/x', 'C:/x', 'a\\b', 'js/../../x']) {
    assert.throws(() => readZip(zipOf([{ name, data: 'x' }])), /draw\.war: unsafe entry name/, name);
  }
  const root = await tempDir(t, 'drawio-');
  const cache = await cacheDir(t);
  const war = warOf([{ name: '../../x', data: 'escaped\n' }]);
  await assert.rejects(fetchDrawio({ root, env: {}, cache, download: served(war).download, pin: pinOf(war) }), /unsafe entry name/);
  for (const path of [join(root, 'x'), vendor(root, 'x'), vendor(root, 'drawio'), vendor(root, 'drawio.tmp')]) assert.equal(existsSync(path), false, path);
});

test('an unsupported method or an encrypted entry throws on reading the directory; a CRC mismatch throws on inflating and leaves no folder behind (#955)', async (t) => {
  assert.throws(() => readZip(zipOf([{ name: 'a.txt', data: 'x', method: 9 }])), /a\.txt uses unsupported method 9/);
  assert.throws(() => readZip(zipOf([{ name: 'a.txt', data: 'x', flags: 1 }])), /a\.txt is encrypted/);
  const bad: Entry = { name: 'js/bad.js', data: 'bad\n', crc: (crc32(Buffer.from('bad\n')) ^ 1) >>> 0 };
  assert.throws(() => readZip(zipOf([bad])).map((entry) => entry.bytes()), /js\/bad\.js fails its CRC-32/);
  const root = await tempDir(t, 'drawio-');
  const cache = await cacheDir(t);
  const war = warOf([bad]);
  await assert.rejects(fetchDrawio({ root, env: {}, cache, download: served(war).download, pin: pinOf(war) }), /CRC-32/);
  assert.equal(existsSync(vendor(root, 'drawio')), false);
  assert.equal(existsSync(vendor(root, 'drawio.tmp')), false, 'the staging folder of a failed run is removed');
});

test('prunedEntries keeps what no pruned prefix starts and inflates nothing: a pruned entry with a bad CRC never throws (#955)', () => {
  const entries = readZip(zipOf([{ name: 'index.html', data: 'x' }, { name: 'WEB-INF/web.xml', data: 'y', crc: 1 }, { name: 'js/', method: 0 }]));
  assert.deepEqual(entries.map((entry) => entry.name), ['index.html', 'WEB-INF/web.xml'], 'a folder entry is no file');
  assert.deepEqual(prunedEntries(entries).map((entry) => entry.name), ['index.html']);
});

test('HIVE_SKIP_DRAWIO=1 returns without a request and writes nothing (#955)', async (t) => {
  const root = await tempDir(t, 'drawio-');
  const cache = await cacheDir(t);
  const { download, asked } = served(warOf());
  await fetchDrawio({ root, env: { HIVE_SKIP_DRAWIO: '1' }, cache, download, pin: pinOf(warOf()) });
  assert.deepEqual(asked, []);
  assert.equal(existsSync(join(root, 'vendor')), false);
});

test('a truncated or garbage buffer throws draw.war\'s own error, never a raw RangeError (#955)', () => {
  for (const buffer of [Buffer.alloc(0), Buffer.from('PK'), Buffer.alloc(64, 7)]) {
    assert.throws(() => readZip(buffer), /^Error: draw\.war: no end of central directory record$/, `${buffer.length} bytes`);
  }
});

// a war, its pin, a cache of its own and two roots: what a cache test starts from
async function shared(t: TestContext) {
  const war = warOf();
  return { war, pin: pinOf(war), cache: await cacheDir(t), first: await tempDir(t, 'drawio-'), second: await tempDir(t, 'drawio-') };
}

test('a miss downloads and stores the war; a second checkout installs from the cache with no download (#1361)', async (t) => {
  const { war, pin, cache, first, second } = await shared(t);
  await fetchDrawio({ root: first, env: {}, cache, download: served(war).download, pin });
  assert.deepEqual(readFileSync(entryOf(cache, pin)), war);
  assert.deepEqual(readdirSync(cache), [`${pin.version}-${pin.sha256}.war`], 'no lock or temp file is left');
  const again = served(war);
  await fetchDrawio({ root: second, env: {}, cache, download: again.download, pin });
  assert.deepEqual(again.asked, []);
  assert.ok(installed(second));
});

test('a corrupt cache entry is downloaded again and replaced (#1361)', async (t) => {
  const { war, pin, cache, first } = await shared(t);
  writeFileSync(entryOf(cache, pin), war.subarray(0, 40));
  const { download, asked } = served(war);
  await fetchDrawio({ root: first, env: {}, cache, download, pin });
  assert.equal(asked.length, 1);
  assert.deepEqual(readFileSync(entryOf(cache, pin)), war);
  assert.ok(installed(first));
});

test('a download that does not match the pin is never stored (#1361)', async (t) => {
  const { war, cache, first } = await shared(t);
  const pin = { ...pinOf(war), sha256: '0'.repeat(64) };
  await assert.rejects(fetchDrawio({ root: first, env: {}, cache, download: served(war).download, pin }), /does not match/);
  assert.deepEqual(readdirSync(cache), []);
});

test('two installs at the same time download once and both install (#1361)', async (t) => {
  const { war, pin, cache, first, second } = await shared(t);
  const asked: string[] = [];
  const download = async (url: string): Promise<Buffer> => { asked.push(url); await sleep(50); return war; };
  await Promise.all([first, second].map((root) => fetchDrawio({ root, env: {}, cache, download, pin })));
  assert.equal(asked.length, 1);
  assert.ok(installed(first) && installed(second));
});

test('when the holder of the lock fails, the one waiting downloads (#1361)', async (t) => {
  const { war, pin, cache, first, second } = await shared(t);
  const failing = async (): Promise<Buffer> => { await sleep(50); throw new Error('reset'); };
  const next = served(war);
  const [holder, waiter] = await Promise.allSettled([
    fetchDrawio({ root: first, env: {}, cache, download: failing, pin }),
    fetchDrawio({ root: second, env: {}, cache, download: next.download, pin }),
  ]);
  assert.equal(holder.status, 'rejected');
  assert.equal(waiter.status, 'fulfilled');
  assert.equal(next.asked.length, 1);
  assert.ok(installed(second));
});

test('a lock of a dead process, or one older than any download, is dropped (#1361)', async (t) => {
  const dead = '2147483647'; // no OS hands it out; the pid of a child that ended could be another process's by now
  for (const [holder, age] of [[dead, 0], [String(process.pid), 7 * 60], ['', 7 * 60]] as const) {
    const { war, pin, cache, first } = await shared(t);
    const lock = `${entryOf(cache, pin)}.lock`;
    writeFileSync(lock, holder);
    const then = new Date(Date.now() - age * 1000);
    utimesSync(lock, then, then);
    await fetchDrawio({ root: first, env: {}, cache, download: served(war).download, pin });
    assert.ok(installed(first), `holder ${holder}`);
    assert.equal(existsSync(lock), false);
  }
});

test('a fresh lock with no pid yet is a holder still writing: it is waited on (#1361)', async (t) => {
  const { war, pin, cache, first } = await shared(t);
  const lock = `${entryOf(cache, pin)}.lock`;
  writeFileSync(lock, '');
  const { download, asked } = served(war);
  const run = fetchDrawio({ root: first, env: {}, cache, download, pin });
  await sleep(300);
  assert.deepEqual(asked, []);
  rmSync(lock);
  await run;
  assert.equal(asked.length, 1);
});

test('a cache that cannot be created, or an entry that cannot be stored, warns once and still installs (#1361)', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { war, pin, cache, first, second } = await shared(t);
  writeFileSync(join(cache, 'file'), 'a plain file where the cache folder should be');
  await fetchDrawio({ root: first, env: {}, cache: join(cache, 'file', 'drawio'), download: served(war).download, pin });
  assert.ok(installed(first));
  assert.equal(warn.mock.callCount(), 1);
  mkdirSync(entryOf(cache, pin)); // a folder where the war goes: the rename over it fails
  await fetchDrawio({ root: second, env: {}, cache, download: served(war).download, pin });
  assert.ok(installed(second));
  assert.equal(warn.mock.callCount(), 2);
  assert.deepEqual(readdirSync(cache).filter((name) => /\.(tmp|lock)$/.test(name)), []);
});

test('a lock that never goes stale is waited for only as long as a download can run, then the install goes on without the cache (#1361)', async (t) => {
  const { war, pin, cache, first } = await shared(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const lock = `${entryOf(cache, pin)}.lock`;
  writeFileSync(lock, String(process.pid));
  const later = new Date(Date.now() + 24 * 60 * 60 * 1000); // dated ahead, by a live process: neither its age nor its pid drops it
  utimesSync(lock, later, later);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const install = fetchDrawio({ root: first, env: {}, cache, download: served(war).download, pin });
  t.mock.timers.tick(7 * 60 * 1000);
  await install;
  assert.ok(installed(first));
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(existsSync(lock), 'another holder\'s lock is left alone');
});

test('a file already at the temp path is never written through: the store warns and the install goes on (#1361)', async (t) => {
  const { war, pin, cache, first } = await shared(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const target = join(first, 'mine');
  mkdirSync(first, { recursive: true });
  writeFileSync(target, 'mine');
  linkSync(target, `${entryOf(cache, pin)}.${process.pid}.tmp`); // a hard link stands for a planted symlink, which win32 makes only with a privilege
  await fetchDrawio({ root: first, env: {}, cache, download: served(war).download, pin });
  assert.equal(readFileSync(target, 'utf8'), 'mine');
  assert.ok(installed(first));
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(readdirSync(cache), []);
});

test('a home folder that cannot be resolved never fails a skipped install, and only costs the cache otherwise (#1361)', async (t) => {
  const { war, pin, first } = await shared(t);
  const warn = t.mock.method(console, 'warn', () => {});
  t.mock.method(os, 'homedir', () => { throw new Error('uv_os_homedir returned ENOENT'); });
  syncBuiltinESMExports(); // the script's named import sees the mock only after a sync
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await fetchDrawio({ root: first, env: { HIVE_SKIP_DRAWIO: '1' }, download: served(war).download, pin });
  assert.equal(existsSync(join(first, 'vendor')), false);
  await fetchDrawio({ root: first, env: {}, download: served(war).download, pin });
  assert.ok(installed(first));
  assert.equal(warn.mock.callCount(), 1);
});

test('a failed download is one line naming draw.io, the URL and HIVE_SKIP_DRAWIO=1, keeping the cause (#1361)', async (t) => {
  const { pin, cache, first } = await shared(t);
  const cases: readonly (readonly [Error, string])[] = [
    [new TypeError('fetch failed', { cause: new Error('getaddrinfo\nENOTFOUND') }), 'getaddrinfo ENOTFOUND'],
    [new TypeError('fetch failed', { cause: Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }) }), 'ECONNREFUSED'],
    [new Error('The operation was aborted due to timeout'), 'The operation was aborted due to timeout'],
  ];
  for (const [error, cause] of cases) {
    const download = async (): Promise<Buffer> => { throw error; };
    await assert.rejects(fetchDrawio({ root: first, env: {}, cache, download, pin }), {
      message: `draw.io: could not download ${pin.url} (${cause}); set HIVE_SKIP_DRAWIO=1 to install without it`, cause: error,
    });
  }
});

test('a non-2xx answer names the status and the URL only once (#1361)', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }));
  const { pin, cache, first } = await shared(t);
  await assert.rejects(fetchDrawio({ root: first, env: {}, cache, pin }), {
    message: `draw.io: could not download ${pin.url} (HTTP 404); set HIVE_SKIP_DRAWIO=1 to install without it`,
  });
});

test('both entry points print a failed download as one line, no stack, and exit 1 (#1361)', async (t) => {
  // the child's fetch is replaced before the script runs: no network
  const offline = "data:text/javascript,globalThis.fetch = async () => { throw new TypeError('fetch failed', { cause: new Error('offline') }); };";
  for (const script of ['fetch-drawio.mjs', 'postinstall.mjs']) {
    const root = await tempDir(t, 'drawio-');
    const helper = join(root, 'node_modules', 'node-pty', 'prebuilds', 'darwin-test');
    mkdirSync(helper, { recursive: true });
    writeFileSync(join(helper, 'spawn-helper'), '');
    const env = { ...process.env, HIVE_SKIP_DRAWIO: '', XDG_CACHE_HOME: await cacheDir(t) };
    const path = fileURLToPath(new URL(`../../scripts/${script}`, import.meta.url));
    const run = spawnSync(process.execPath, ['--import', offline, path], { cwd: root, env, encoding: 'utf8' });
    assert.equal(run.status, 1, script);
    assert.equal(run.stderr.trim(), `draw.io: could not download ${DRAWIO_PIN.url} (offline); set HIVE_SKIP_DRAWIO=1 to install without it`, script);
  }
});

test('the cache folder is XDG_CACHE_HOME when absolute, else the platform\'s own (#1361)', () => {
  const xdg = { XDG_CACHE_HOME: '/x' };
  assert.equal(drawioCacheDir('linux', xdg, '/h'), '/x/agent-hive/drawio');
  assert.equal(drawioCacheDir('darwin', xdg, '/h'), '/x/agent-hive/drawio');
  assert.equal(drawioCacheDir('linux', { XDG_CACHE_HOME: 'rel' }, '/h'), '/h/.cache/agent-hive/drawio');
  assert.equal(drawioCacheDir('darwin', {}, '/h'), '/h/Library/Caches/agent-hive/drawio');
  assert.equal(drawioCacheDir('win32', { LOCALAPPDATA: 'D:\\local' }, 'C:\\h'), 'D:\\local\\agent-hive\\drawio');
  assert.equal(drawioCacheDir('win32', { LOCALAPPDATA: 'rel' }, 'C:\\h'), 'C:\\h\\AppData\\Local\\agent-hive\\drawio');
  assert.equal(drawioCacheDir('win32', { XDG_CACHE_HOME: 'E:\\c' }, 'C:\\h'), 'E:\\c\\agent-hive\\drawio');
});
