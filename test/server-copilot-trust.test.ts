import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import { ALL_AGENTS } from '../src/agents.js';
import { type Machine, MachineError, type MachineFs } from '../src/machine.js';
import { type CopilotTrustRouteDeps, registerCopilotTrustRoute } from '../src/server-copilot-trust.js';
import type { AgentAvailability, UntrustedFolder } from '../src/types.js';
import { fakeMachine, fakeWsl, machineWith, statsOf } from './fake-machine.js';
import { tempDir } from './temp-dir.js';

// GET /settings/copilot-trust (#880, #1332): the saved workspace folders Copilot would stop in on its trust screen, each against the Copilot
// config of its own machine: a temp COPILOT_HOME for this computer, a fake disk for a distro.

interface Rig { saved: UntrustedFolder[]; machines: Record<string, Machine>; over?: Partial<Pick<CopilotTrustRouteDeps, 'isStopped' | 'distroMs'>>; used?: string[] }

async function trustRead(t: TestContext, { saved, machines, over = {}, used = [] }: Rig): Promise<[number, unknown]> {
  const app = express();
  registerCopilotTrustRoute(app, {
    workspaces: () => saved, isStopped: async () => false, ...over,
    machineFor: ({ machine = 'local' }) => { used.push(machine); return machines[machine] as Machine; },
  });
  // bound to the host the fetch calls: a wildcard bind can share its port number with another test's 127.0.0.1 server
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/settings/copilot-trust`);
  return [res.status, await res.json()];
}

const local = (path: string): UntrustedFolder => ({ machine: 'local', path });
const onX = (path: string): UntrustedFolder => ({ machine: 'wsl:X', path });
const NO_COPILOT: AgentAvailability[] = [{ agent: 'claude', available: true }, { agent: 'copilot', available: false }];

// The distro X, whose Copilot trusts `trusted`. `stat`: how its helper's first call goes
function distro(trusted: string[], { stat = async () => {}, agents = ALL_AGENTS }: { stat?: () => Promise<void>; agents?: readonly AgentAvailability[] } = {}): Machine {
  const fs = {
    stat: async () => { await stat(); return statsOf('folder'); },
    readFile: (async (path: string) => {
      assert.equal(path, '/home/u/.copilot/config.json');
      return JSON.stringify({ trustedFolders: trusted });
    }) as unknown as MachineFs['readFile'],
  };
  return fakeWsl('X', { agents, env: {}, info: { platform: 'linux', homedir: '/home/u' }, fs });
}

// This computer, whose Copilot trusts nothing, so every folder of its own is listed
async function localMachine(t: TestContext): Promise<Machine> {
  const home = await tempDir(t, 'copilot-trust-home-');
  await writeFile(join(home, 'config.json'), JSON.stringify({ trustedFolders: [] }));
  return machineWith({ copilotHome: home });
}

test('GET /settings/copilot-trust answers the saved workspace paths no trustedFolders entry covers, in config order and as saved; a missing config.json answers [] (#880)', async (t) => {
  const root = await tempDir(t, 'copilot-trust-ws-');
  const home = await tempDir(t, 'copilot-trust-home-');
  const [trusted, inside, second, first] = [join(root, 'trusted'), join(root, 'trusted', 'repo'), join(root, 'b'), join(root, 'a')];
  await mkdir(inside, { recursive: true });
  await mkdir(second);
  await mkdir(first);
  const rig: Rig = { saved: [local(second), local(inside), local(first)], machines: { local: machineWith({ copilotHome: home }) } };
  assert.deepEqual(await trustRead(t, rig), [200, { uncovered: [] }], 'no config.json: unknown, so no hint');
  await writeFile(join(home, 'config.json'), JSON.stringify({ trustedFolders: [trusted] }));
  assert.deepEqual(await trustRead(t, rig), [200, { uncovered: [local(second), local(first)] }]);
});

test('each workspace is read against its own machine\'s config, and the answer keeps the config\'s order, with the machine (#1332)', async (t) => {
  const saved = [onX('/home/u/site'), local('/a'), onX('/work/api'), local('/b')];
  const machines = { local: await localMachine(t), 'wsl:X': distro(['/work']) };
  assert.deepEqual(await trustRead(t, { saved, machines }), [200, { uncovered: [onX('/home/u/site'), local('/a'), local('/b')] }]);
});

test('a stopped distro\'s machine gets no call at all, and its folders are not listed (#1332)', async (t) => {
  const used: string[] = [];
  const asked: string[] = [];
  const isStopped = async (id: string): Promise<boolean> => { asked.push(id); return true; };
  const rig: Rig = { saved: [onX('/home/u/site'), local('/a')], machines: { local: await localMachine(t) }, over: { isStopped }, used };
  assert.deepEqual(await trustRead(t, rig), [200, { uncovered: [local('/a')] }]);
  assert.deepEqual([asked, used], [['wsl:X'], ['local']]);
});

test('a distro that never answers, is slow to say it is stopped, fails, or fails after its time leaves the local answer whole (#1332)', async (t) => {
  const never = (): Promise<never> => new Promise(() => {});
  const down = (): MachineError => new MachineError('machine wsl:X is unavailable: helper_failed', { code: MachineError.UNAVAILABLE, reason: 'helper_failed' });
  const cases: [string, Machine, Rig['over']][] = [
    ['never answers', distro([], { stat: never }), { distroMs: 20 }],
    ['isStopped hangs', distro([]), { distroMs: 20, isStopped: never }],
    ['fails', distro([], { stat: async () => { throw down(); } }), {}],
    ['fails late', distro([], { stat: async () => { await sleep(40); throw down(); } }), { distroMs: 10 }],
  ];
  const machine = await localMachine(t);
  for (const [label, x, over] of cases) {
    assert.deepEqual(await trustRead(t, { saved: [onX('/home/u/site'), local('/a')], machines: { local: machine, 'wsl:X': x }, over }), [200, { uncovered: [local('/a')] }], label);
  }
  await sleep(60); // the late failure lands inside the test: one nobody handles would fail it
});

test('a machine without Copilot lists nothing, this computer included (#1332)', async (t) => {
  const none = fakeMachine({ env: {}, agents: NO_COPILOT, fs: { readFile: async () => assert.fail('no Copilot, no config to read') } });
  const saved = [local('/a'), onX('/home/u/site')];
  assert.deepEqual(await trustRead(t, { saved, machines: { local: none, 'wsl:X': distro([]) } }), [200, { uncovered: [onX('/home/u/site')] }]);
  assert.deepEqual(await trustRead(t, { saved, machines: { local: await localMachine(t), 'wsl:X': distro([], { agents: NO_COPILOT }) } }), [200, { uncovered: [local('/a')] }]);
});
