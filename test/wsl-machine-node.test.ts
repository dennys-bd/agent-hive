// The Hive's Node under a distro's machine (#1314), over the fake wsl.exe: a small archive whose node is a script that runs this test's own.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BRING_LINE, type NodeStore } from '../src/wsl/hive-node.js';
import type { WslMachine } from '../src/wsl/wsl-machine.js';
import { ownPath, standIns } from './fake-distro.js';
import { type NodeServer, nodeServer, REAL_NODE, storeOver, type TestStore, until } from './node-archive.js';
import { NO_SCRIPT_NODE } from './posix-only.js';
import { tempDir } from './temp-dir.js';
import { probes, refusedWith, type Rig, rig, spawnedWith } from './wsl-machine-rig.js';

const VERSION = process.versions.node;
const DOWNLOADING = refusedWith('node_downloading');
const OLD_OWN = { node: 'own.version=20.11.0' }; // what the probe hears from a node 20
// a node of the Hive's from an older pin: it says so to the probe, and runs everything else
const OUTDATED = `#!/bin/sh\nif [ "$1" = -e ]; then '${process.execPath}' "$@" | /usr/bin/sed 's/^hive.version=.*/hive.version=24.0.0/'; else exec '${process.execPath}' "$@"; fi\n`;

interface Given { own?: Record<string, string>; machine?: string; libc?: string; isUsed?: boolean; server?: NodeServer; onNode?: (nodes: NodeStore, folder: string) => void }
type NodeRig = Rig & { machine: WslMachine; server: NodeServer; store: TestStore; call(): Promise<unknown> };

// A distro on x64 with glibc and no node but what `own` puts there. isUsed: a saved workspace names it
async function distroWith(t: TestContext, { own = {}, machine = 'x86_64', libc = 'glibc 2.41', isUsed = true, server, onNode }: Given = {}): Promise<NodeRig> {
  const from = server ?? await nodeServer(t);
  const place = { folder: '' };
  const store: TestStore = storeOver(t, from, await tempDir(t, 'hive-home-'), onNode === undefined ? {} : { onNode: () => onNode(store.nodes, place.folder) });
  const r = await rig(t, { node: 'node', hiveNodes: store.nodes, isUsed: () => isUsed });
  place.folder = r.folder;
  await ownPath(r.home);
  await standIns(r.home, { uname: machine, getconf: libc, ...own });
  return { ...r, server: from, store, call: () => r.machine.fs.stat(r.home) };
}

async function putNode(r: Rig, script: string): Promise<void> {
  await mkdir(r.folder, { recursive: true });
  await writeFile(join(r.folder, 'node'), script);
  await chmod(join(r.folder, 'node'), 0o755);
}

test('with no node, an old one or a broken one, whenReady ends with the helper on the Hive\'s Node (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  for (const own of [{}, OLD_OWN, { node: '' }]) {
    const r = await distroWith(t, { own });
    await r.machine.whenReady();
    await r.call();
    assert.deepEqual([r.machine.hiveNode(), r.server.hits(), spawnedWith(r, BRING_LINE).length], [VERSION, 1, 1], JSON.stringify(own));
    assert.equal(await readFile(join(r.folder, 'node'), 'utf8'), REAL_NODE);
  }
});

test('the distro\'s own node of 24 runs the helper though the Hive\'s is there, and nothing is fetched (#1314)', async (t) => {
  const server = await nodeServer(t);
  const r = await rig(t, { hiveNodes: storeOver(t, server, await tempDir(t, 'hive-home-')).nodes, isUsed: () => true });
  await putNode(r, REAL_NODE);
  await r.machine.whenReady();
  await r.machine.fs.stat(r.home);
  assert.deepEqual([r.machine.hiveNode(), server.hits()], [undefined, 0]);
});

test('on arm64 and on musl the refusal is the distro\'s own, and nothing is fetched (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  for (const other of [{ machine: 'aarch64' }, { libc: '' }]) {
    for (const [own, reason] of [[{}, 'node_missing'], [OLD_OWN, 'node_old']] as const) {
      const r = await distroWith(t, { ...other, own });
      await assert.rejects(r.machine.whenReady(), refusedWith(reason));
      assert.equal(r.server.hits(), 0);
    }
  }
});

test('while it downloads every call is refused at once and probes nothing; whenReady alone waits (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const server = await nodeServer(t);
  const release = server.hold();
  const r = await distroWith(t, { server });
  await assert.rejects(r.call(), DOWNLOADING);
  await assert.rejects(r.machine.exec('ls', []), DOWNLOADING);
  assert.equal(probes(r), 1);
  const waiting = r.machine.whenReady();
  release();
  await waiting;
  await r.call();
  assert.deepEqual([server.hits(), r.store.told], [1, ['wsl:Debian node_downloading', 'wsl:Debian done']]);
});

test('a distro no workspace uses is refused as needing it and fetches nothing, until someone waits for it (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const r = await distroWith(t, { isUsed: false });
  await assert.rejects(r.call(), refusedWith('node_needed'));
  assert.equal(r.server.hits(), 0);
  await r.machine.whenReady();
  await r.call();
  assert.equal(r.server.hits(), 1);
});

test('a failure refuses every later call and starts nothing; whenReady tries again (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const server = await nodeServer(t);
  server.setDown(true);
  const r = await distroWith(t, { server });
  await assert.rejects(r.machine.whenReady(), refusedWith('node_failed'));
  const before = [probes(r), server.hits()];
  await assert.rejects(r.call(), refusedWith('node_failed'));
  assert.deepEqual([probes(r), server.hits()], before);
  server.setDown(false);
  await r.machine.whenReady();
  await r.call();
  assert.equal(server.hits(), (before[1] ?? 0) + 1);
});

test('a download that is not the pinned file never reaches the distro (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const r = await distroWith(t, { server: await nodeServer(t, { sha256: '0'.repeat(64) }) });
  await assert.rejects(r.machine.whenReady(), refusedWith('node_failed'));
  assert.equal(spawnedWith(r, BRING_LINE).length, 0);
});

test('a copy that does not run there leaves the distro\'s own reason (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  for (const [own, reason] of [[{}, 'node_missing'], [OLD_OWN, 'node_old']] as const) {
    const r = await distroWith(t, { own, server: await nodeServer(t, { script: '#!/bin/sh\nexit 126\n' }) });
    await assert.rejects(r.machine.whenReady(), refusedWith(reason));
  }
});

test('a Node that is gone right after it was brought is a failure, never a second job (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const r = await distroWith(t, { onNode: (nodes, folder) => { if (nodes.stateOf('wsl:Debian') === undefined) rmSync(join(folder, 'node'), { force: true }); } });
  await assert.rejects(r.machine.whenReady(), refusedWith('node_failed'));
  assert.equal(spawnedWith(r, BRING_LINE).length, 1);
});

test('an older Node of the Hive\'s runs the helper at once, and the pinned one replaces it with no status and no event (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const r = await distroWith(t);
  await putNode(r, OUTDATED);
  await r.call();
  assert.equal(r.machine.hiveNode(), '24.0.0');
  await until(async () => (await readFile(join(r.folder, 'node'), 'utf8')) === REAL_NODE, 'the pinned node');
  await r.call();
  assert.deepEqual([r.store.nodes.stateOf('wsl:Debian'), r.store.told], [undefined, []]);
});

test('an update that fails leaves the helper running and one log line (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  const server = await nodeServer(t);
  server.setDown(true);
  const r = await distroWith(t, { server });
  await putNode(r, OUTDATED);
  await r.call();
  await until(() => r.logs.some((line) => line.includes('could not be updated')), 'the log line');
  await r.call();
  assert.equal(r.store.nodes.stateOf('wsl:Debian'), undefined);
});

test('closing the store or the machine ends a wait at once, as closed (#1314)', { skip: NO_SCRIPT_NODE }, async (t) => {
  for (const close of [(r: NodeRig) => r.store.nodes.close(), (r: NodeRig) => r.machine.close()]) {
    const server = await nodeServer(t);
    server.hold();
    const r = await distroWith(t, { server });
    const waiting = r.machine.whenReady();
    waiting.catch(() => undefined); // asserted below; until then it is not an unhandled rejection
    await until(() => server.hits() === 1, 'the request');
    close(r);
    await assert.rejects(waiting, refusedWith('closed'));
  }
});
