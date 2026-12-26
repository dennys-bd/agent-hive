import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type AgentMachineDeps, agentMachine, noMachineRefusal, type Wanted } from '../src/agent-machine.js';
import { MachineError } from '../src/machine.js';
import { createMachines } from '../src/machines.js';
import { AGENT_IDS, type AgentAvailability, type MachineTool } from '../src/types.js';
import type { VersionedMachine } from '../src/wsl/distro-status.js';
import type { DistroTools } from '../src/wsl/distro-tools.js';
import type { WslDeps } from '../src/wsl/wsl-exe.js';
import { fakeMachine, fakeWsl, statsOf } from './fake-machine.js';
import { fixedDetected } from './fixtures/detected.js';

interface Distro { has?: Wanted[]; read?: 'undefined' | 'throws'; isNodeOld?: true }
interface Over { local?: Wanted[]; platform?: NodeJS.Platform; running?: string[][]; used?: string[]; distros?: Record<string, Distro> }
interface Rig { deps: AgentMachineDeps; listings: string[][]; built: string[]; reads: string[]; helpers: string[] }

const agentsOf = (has: readonly Wanted[]): AgentAvailability[] => AGENT_IDS.map((agent) => ({ agent, available: has.includes(agent) }));
const ghOf = (has: readonly Wanted[]): { tool: 'gh'; available: boolean } => ({ tool: 'gh', available: has.includes('gh') });

// running: what each `-l --running -q` answers in turn, the last one repeated. listings, built, reads and helpers: every way a call could
// reach wsl.exe or a distro, in order
function rig({ local = [], platform = 'win32', running = [[]], used = [], distros = {} }: Over = {}): Rig {
  const listings: string[][] = [];
  const built: string[] = [];
  const reads: string[] = [];
  const helpers: string[] = [];
  const run: WslDeps['run'] = async (_file, args) => {
    listings.push(args);
    const names = running[Math.min(listings.length, running.length) - 1] ?? [];
    return { stdout: Buffer.from(names.map((name) => `${name}\r\n`).join(''), 'utf16le'), stderr: Buffer.alloc(0) };
  };
  const machineOf = (name: string): VersionedMachine => {
    const { has = [], read, isNodeOld } = distros[name] ?? {};
    built.push(name);
    const stat = async () => {
      helpers.push(name);
      if (isNodeOld) throw new MachineError('no helper', { code: MachineError.UNAVAILABLE, reason: 'node_old' });
      return statsOf('folder');
    };
    const readTools = async (): Promise<DistroTools | undefined> => {
      reads.push(name);
      if (read === 'throws') throw new Error('boom');
      const tools: MachineTool[] = [ghOf(has)];
      return read === 'undefined' ? undefined : { agents: agentsOf(has), tools, path: '/usr/bin' };
    };
    return { ...fakeWsl(name, { fs: { stat } }), readTools };
  };
  const machines = createMachines({ local: fakeMachine(), platform: 'win32', wsl: machineOf });
  const deps: AgentMachineDeps = {
    machines, platform, wsl: { command: ['wsl.exe'], run, env: {} }, detected: fixedDetected(agentsOf(local), [ghOf(local)]),
    workspaces: () => used.map((machine) => ({ machine })),
  };
  return { deps, listings, built, reads, helpers };
}

// The machine's id, or every machine asked
async function picked(r: Rig, wanted: Wanted): Promise<string | string[]> {
  const answer = await agentMachine(r.deps, wanted);
  return 'machine' in answer ? answer.machine.id : answer.asked;
}

for (const wanted of ['claude', 'gh'] as const) {
  test(`${wanted} on the local machine is answered there and no wsl.exe runs (#1333)`, async () => {
    const r = rig({ local: [wanted], running: [['A']], used: ['wsl:A'], distros: { A: { has: [wanted] } } });
    assert.equal(await picked(r, wanted), 'local');
    assert.deepEqual([r.listings, r.built], [[], []]);
  });

  test(`${wanted} in a used distro wins over an unused one listed before it (#1333)`, async () => {
    const r = rig({ running: [['A', 'B']], used: ['local', 'wsl:B'], distros: { A: { has: [wanted] }, B: { has: [wanted] } } });
    assert.equal(await picked(r, wanted), 'wsl:B');
    assert.deepEqual([r.reads, r.built], [['B'], ['B']]);
  });

  test(`${wanted} only in a running distro no workspace uses is answered after one read of it (#1333)`, async () => {
    const r = rig({ running: [['A', 'B']], used: ['wsl:A'], distros: { A: {}, B: { has: [wanted] } } });
    assert.equal(await picked(r, wanted), 'wsl:B');
    assert.deepEqual([r.reads, r.helpers], [['A', 'B'], ['B']], 'a distro without it never has its helper asked');
  });

  test(`${wanted} nowhere answers every machine asked, local first (#1333)`, async () => {
    assert.deepEqual(await picked(rig({ running: [['A', 'B']], used: ['wsl:B'] }), wanted), ['local', 'wsl:B', 'wsl:A']);
  });
}

test('off win32 only the local machine is asked (#1333)', async () => {
  const r = rig({ platform: 'darwin', running: [['A']], distros: { A: { has: ['claude'] } } });
  assert.deepEqual(await picked(r, 'claude'), ['local']);
  assert.deepEqual([r.listings, r.built], [[], []]);
});

test('a stopped distro is never built, though a workspace uses it, and only the running ones are listed (#1333)', async () => {
  const r = rig({ running: [[]], used: ['wsl:C'], distros: { C: { has: ['claude'] } } });
  assert.deepEqual(await picked(r, 'claude'), ['local']);
  assert.deepEqual([r.listings, r.built], [[['-l', '--running', '-q']], []]);
});

test('a distro that stops after the first listing is neither read nor said to have been asked (#1333)', async () => {
  const r = rig({ running: [['A', 'B'], ['A']], distros: { A: {}, B: { has: ['claude'] } } });
  assert.deepEqual(await picked(r, 'claude'), ['local', 'wsl:A']);
  assert.deepEqual(r.built, ['A']);
});

test('a distro whose node is old is passed over, and was asked (#1333)', async () => {
  const old: Distro = { has: ['claude'], isNodeOld: true };
  assert.equal(await picked(rig({ running: [['A', 'B']], distros: { A: old, B: { has: ['claude'] } } }), 'claude'), 'wsl:B');
  assert.deepEqual(await picked(rig({ running: [['A']], distros: { A: old } }), 'claude'), ['local', 'wsl:A']);
});

test('a read that fails or throws moves on to the next distro (#1333)', async () => {
  const r = rig({ running: [['A', 'B', 'C']], distros: { A: { read: 'undefined' }, B: { read: 'throws' }, C: { has: ['claude'] } } });
  assert.equal(await picked(r, 'claude'), 'wsl:C');
});

test('the refusal keeps the local words when only this machine was asked, else names every machine, in both languages (#1333)', () => {
  assert.equal(noMachineRefusal('claude', ['local'], 'en'), 'agent claude is not on PATH: install it, then restart the Hive');
  assert.equal(noMachineRefusal('claude', ['local', 'wsl:A', 'wsl:B'], 'en'), 'agent claude is not available on local, wsl:A, wsl:B');
  assert.equal(noMachineRefusal('claude', ['local', 'wsl:A'], 'pt'), 'o agente claude não está disponível em local, wsl:A');
});
