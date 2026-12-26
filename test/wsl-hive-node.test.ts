// The Hive's Node on the host and into a distro (#1314): the checked archive, the copy, and each distro's job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, truncate, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { MachineError } from '../src/machine.js';
import { BRING_LINE, bringNode, causeOf, NodeUnfit } from '../src/wsl/hive-node.js';
import { DISTRO, fakeWslDeps, spawnChild } from './fake-distro.js';
import { answering, nodeServer, REAL_NODE, storeOver, until } from './node-archive.js';
import { assertMode, NO_SCRIPT_NODE } from './posix-only.js';
import { tempDir } from './temp-dir.js';

const open = (): AbortSignal => new AbortController().signal;
const [A, B] = ['wsl:A', 'wsl:B'];
const noCopy = async (): Promise<void> => undefined;

test('the archive is downloaded once, checked and kept alone in the Hive\'s home; one that no longer matches is downloaded again (#1314)', async (t) => {
  const [home, server] = [await tempDir(t, 'hive-home-'), await nodeServer(t)];
  const { nodes } = storeOver(t, server, home);
  await mkdir(join(home, 'node'));
  await writeFile(join(home, 'node', 'node-v1.tar.gz'), 'an older pin\'s');
  const [first, second] = await Promise.all([nodes.archive(open()), nodes.archive(open())]);
  assert.deepEqual([first, second, server.hits()], [join(home, 'node', basename(server.pin.url)), first, 1], 'two at once make one request');
  assert.deepEqual(await readdir(join(home, 'node')), [basename(first)]);
  await nodes.archive(open());
  assert.equal(server.hits(), 1);
  await writeFile(first, 'cut');
  await nodes.archive(open());
  assert.equal(server.hits(), 2);
});

test('an archive whose hash is not the pin\'s is refused and leaves no file (#1314)', async (t) => {
  const [home, server] = [await tempDir(t, 'hive-home-'), await nodeServer(t, { sha256: '0'.repeat(64) })];
  await assert.rejects(storeOver(t, server, home).nodes.archive(open()), /SHA-256/);
  assert.deepEqual(await readdir(join(home, 'node')), []);
});

test('a distro that closes stops waiting and leaves the download to the others; close() ends it with no file (#1314)', async (t) => {
  const [home, server] = [await tempDir(t, 'hive-home-'), await nodeServer(t)];
  const release = server.hold();
  const { nodes } = storeOver(t, server, home);
  const gone = new AbortController();
  const [left, stays] = [nodes.archive(gone.signal), nodes.archive(open())];
  await until(() => server.hits() === 1, 'the request');
  gone.abort();
  await assert.rejects(left);
  release();
  assert.ok((await stays).endsWith('.tar.gz'));
  const other = await tempDir(t, 'hive-home-');
  server.hold();
  const closing = storeOver(t, server, other).nodes;
  const waiting = closing.archive(open());
  await until(() => server.hits() === 2, 'the second request');
  closing.close();
  await assert.rejects(waiting);
  await until(async () => (await readdir(join(other, 'node'))).length === 0, 'the partial file removed');
  await assert.rejects(closing.archive(open()), 'closed');
});

test('the copy\'s line has no backslash (#1314)', () => {
  assert.ok(!BRING_LINE.includes('\\'));
});

// A distro's folder and the copy of the server's archive into it
async function copyRig(t: Parameters<typeof tempDir>[0] & Parameters<typeof nodeServer>[0], script: string, version = process.versions.node) {
  const [home, distro, server] = [await tempDir(t, 'hive-home-'), await tempDir(t, 'wsl-distro-'), await nodeServer(t, { script, version })];
  const folder = join(distro, '.config', 'agent-hive', 'wsl');
  const archive = await storeOver(t, server, home).nodes.archive(open());
  const deps = { ...fakeWslDeps(distro), distro: DISTRO, spawn: spawnChild };
  return { folder, archive, bring: (signal = open()) => bringNode(deps, folder, archive, server.pin, signal) };
}

test('bringNode leaves node alone in the folder, for its owner only, in place of an older one (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const r = await copyRig(t, answering('99.0.0'), '99.0.0');
  await mkdir(r.folder, { recursive: true });
  await writeFile(join(r.folder, 'node'), 'an older one');
  await r.bring();
  assert.deepEqual(await readdir(r.folder), ['node']);
  assert.equal(await readFile(join(r.folder, 'node'), 'utf8'), answering('99.0.0'));
  assert.notEqual((await stat(join(r.folder, 'node'))).mode & 0o100, 0, 'it can run');
  await assertMode(t, r.folder, 0o700);
});

test('a copy cut in the middle, or ended by its signal, leaves no node and no temporary folder (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const r = await copyRig(t, REAL_NODE);
  await truncate(r.archive, Math.floor((await stat(r.archive)).size / 2));
  await assert.rejects(r.bring(), (err: unknown) => err instanceof MachineError);
  assert.deepEqual(await readdir(r.folder), []);
  await assert.rejects(r.bring(AbortSignal.abort()));
});

test('a node that does not run there, or answers another version, is unfit and leaves nothing (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  for (const script of ['#!/bin/sh\nexit 126\n', answering('1.2.3')]) {
    const r = await copyRig(t, script);
    await assert.rejects(r.bring(), NodeUnfit);
    assert.deepEqual(await readdir(r.folder), []);
  }
});

test('a job shows as downloading until it ends, tells its start and its end, and asked twice it is one (#1314)', async (t) => {
  const { nodes, told } = storeOver(t, await nodeServer(t), await tempDir(t, 'hive-home-'));
  const copied: string[] = [];
  const copy = async (archive: string): Promise<void> => { copied.push(archive); };
  const jobs = [nodes.bring(A, 'node_missing', copy, open()), nodes.bring(A, 'node_missing', copy, open())];
  assert.deepEqual([nodes.stateOf(A), nodes.stateOf(B)], ['node_downloading', undefined]);
  nodes.forget(A);
  assert.equal(nodes.stateOf(A), 'node_downloading', 'a running job is not forgotten');
  assert.deepEqual(await Promise.all(jobs), [true, true]);
  assert.deepEqual([nodes.stateOf(A), copied.length, told], [undefined, 1, [`${A} node_downloading`, `${A} done`]]);
});

test('a failed job is remembered until forget, as the distro\'s own reason when the Node does not run there; the log has no path (#1314)', async (t) => {
  const [home, server] = [await tempDir(t, 'hive-home-'), await nodeServer(t)];
  const { nodes, lines, told } = storeOver(t, server, home);
  server.setDown(true);
  assert.equal(await nodes.bring(A, 'node_missing', noCopy, open()), true);
  assert.equal(nodes.stateOf(A), 'node_failed');
  assert.deepEqual([lines.length, lines[0]?.includes('503'), lines[0]?.includes(home)], [1, true, false]);
  nodes.forget(A);
  assert.equal(nodes.stateOf(A), undefined);
  server.setDown(false);
  await nodes.bring(A, 'node_old', async () => { throw new NodeUnfit('x'); }, open());
  assert.equal(nodes.stateOf(A), 'node_old');
  nodes.fail(B);
  assert.deepEqual([nodes.stateOf(B), told.length], ['node_failed', 4]);
});

test('a job cut short by close() or by its machine remembers and tells nothing, and no later one starts (#1314)', async (t) => {
  const [home, server] = [await tempDir(t, 'hive-home-'), await nodeServer(t)];
  server.hold();
  const { nodes, told, lines } = storeOver(t, server, home);
  const machine = new AbortController();
  const jobs = [nodes.bring(A, 'node_missing', noCopy, machine.signal), nodes.bring(B, 'node_missing', noCopy, open())];
  machine.abort();
  assert.equal(await jobs[0], false);
  nodes.close();
  assert.equal(await jobs[1], false);
  assert.equal(await nodes.bring(A, 'node_missing', noCopy, open()), false);
  assert.deepEqual([nodes.stateOf(A), nodes.stateOf(B), told.length, lines], [undefined, undefined, 2, []]);
});

test('causeOf names an error with a code by it alone, since its message may hold a path, and any other by its message (#1314)', () => {
  assert.equal(causeOf(Object.assign(new Error('EACCES: /somewhere/of/the/user'), { code: 'EACCES' })), 'Error EACCES');
  assert.equal(causeOf(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) })), 'fetch failed (ENOTFOUND)');
  assert.equal(causeOf(new Error('GET https://example.com: 404')), 'GET https://example.com: 404');
});
