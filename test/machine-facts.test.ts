import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentAvailability, AgentId, MachineStatus } from '../src/types.js';
import { agentPlaces, columnsOf, countedMachines, loginOn } from '../src/ui/lib/machine-facts.js';

const agents = (...found: AgentId[]): AgentAvailability[] => (['claude', 'codex', 'copilot'] as const).map((agent) => ({ agent, available: found.includes(agent) }));
const machine = (id: string, extra: Partial<MachineStatus> = {}): MachineStatus => ({ id, status: 'ready', used: true, lacks: [], ...extra });
const WINDOWS = machine('local', { agents: agents('codex') });
const UBUNTU = machine('wsl:Ubuntu', { agents: agents('claude') });
const STOPPED = machine('wsl:Debian', { status: 'stopped' });
const ids = (machines: readonly MachineStatus[]): string[] => machines.map((m) => m.id);

test('an agent on one of two machines is installed, and says where it is and where it is missing (#1341)', () => {
  assert.deepEqual(agentPlaces('claude', [WINDOWS, UBUNTU]), { state: 'installed', on: ['wsl:Ubuntu'], missingOn: ['local'], unread: [] });
});

test('an agent on no machine is missing only once every counted machine was read (#1341)', () => {
  assert.equal(agentPlaces('copilot', [WINDOWS, UBUNTU]).state, 'missing');
  assert.deepEqual(agentPlaces('copilot', [WINDOWS, STOPPED]), { state: 'unread', on: [], missingOn: ['local'], unread: [{ id: 'wsl:Debian', isStopped: true }] });
  assert.deepEqual(agentPlaces('claude', [machine('wsl:Debian', { status: 'helper_failed' })]).unread, [{ id: 'wsl:Debian', isStopped: false }]);
});

test('a distro without Node 24 that lists its agents was read (#1341)', () => {
  assert.equal(agentPlaces('claude', [{ ...UBUNTU, status: 'node_old' }]).state, 'installed');
  assert.equal(agentPlaces('codex', [{ ...UBUNTU, status: 'node_old' }]).state, 'missing');
});

test('an unused Windows does not count while a distro is used; with nothing used, Windows and the default distro count (#1341)', () => {
  const host = { wsl: true, defaultDistro: 'Ubuntu' };
  const idle = [WINDOWS, UBUNTU, STOPPED].map((m) => ({ ...m, used: false }));
  assert.deepEqual(ids(columnsOf([{ ...WINDOWS, used: false }, UBUNTU], host)), ['wsl:Ubuntu']);
  assert.deepEqual(ids(columnsOf(idle, host)), ['local', 'wsl:Ubuntu']);
  assert.deepEqual(ids(countedMachines({ machines: idle, host }, [], [])), ['local', 'wsl:Ubuntu']);
});

test('without WSL, or off Windows, the local machine alone counts, used or not (#1341)', () => {
  const unused = { ...WINDOWS, used: false };
  assert.deepEqual(countedMachines({ machines: [unused], host: { wsl: false } }, [], ['wsl:Ubuntu']), [unused]);
  assert.deepEqual(countedMachines({ machines: [unused], host: {} }, [], []), [unused]);
});

test('before the answer and after a failed one: the local machine as boot found it, and each workspace\'s distro once, not read (#1341)', () => {
  const failed = [{ id: 'local', status: 'ready', used: false, lacks: [] }]; // what useMachines holds after a failure
  for (const machines of [undefined, failed]) {
    const counted = countedMachines({ machines, host: {} }, agents('codex'), ['wsl:Ubuntu', 'local', 'wsl:Ubuntu']);
    assert.deepEqual(ids(counted), ['local', 'wsl:Ubuntu']);
    assert.deepEqual(agentPlaces('codex', counted).on, ['local']);
    assert.equal(agentPlaces('claude', counted).state, 'unread');
  }
});

test('a local machine with no agents in the answer takes the ones boot found (#1341)', () => {
  const counted = countedMachines({ machines: [machine('local'), UBUNTU], host: { wsl: true } }, agents('codex'), []);
  assert.deepEqual(agentPlaces('codex', counted), { state: 'installed', on: ['local'], missingOn: ['wsl:Ubuntu'], unread: [] });
});

test('a login\'s state, in order: stopped, not ready, list absent, no CLI, login absent, logged out, logged in (#1341)', () => {
  const gh = (available: boolean): Partial<MachineStatus> => ({ tools: [{ tool: 'gh', available }] });
  assert.deepEqual(loginOn(STOPPED, 'claude'), { state: 'stopped' });
  assert.deepEqual(loginOn({ ...UBUNTU, status: 'helper_failed', logins: { claude: { loggedIn: true } } }, 'claude'), { state: 'notChecked' });
  assert.deepEqual(loginOn(UBUNTU, 'gh'), { state: 'notChecked' }, 'its tools were not read');
  assert.deepEqual(loginOn(WINDOWS, 'claude'), { state: 'noCli' });
  assert.deepEqual(loginOn(machine('local', gh(false)), 'gh'), { state: 'noCli' });
  assert.deepEqual(loginOn(UBUNTU, 'claude'), { state: 'notChecked' }, 'its login was not read');
  assert.deepEqual(loginOn({ ...UBUNTU, logins: { claude: { loggedIn: false } } }, 'claude'), { state: 'loggedOut' });
  assert.deepEqual(loginOn({ ...UBUNTU, logins: { claude: { loggedIn: true } } }, 'claude'), { state: 'loggedIn' });
  assert.deepEqual(loginOn(machine('local', { ...gh(true), logins: { gh: { loggedIn: true, account: 'alice' } } }), 'gh'), { state: 'loggedIn', account: 'alice' });
});
