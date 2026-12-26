import { beforeEach, expect, test } from 'vitest';
import { hintOf, machineName, toolName, usersOf } from '@/components/settings/machine-copy';
import { blocksOf, shortVersion } from '@/components/settings/machine-rows';
import { setLanguage } from '@/i18n';
import type { MachineStatus } from '../../src/types';
import { lack, LOCAL, UBUNTU } from './machines-fixtures';

beforeEach(() => setLanguage('en'));

const HOST = { wsl: true, defaultDistro: 'Ubuntu-24.04' };
const WORKSPACES = [{ name: 'core-api', machine: 'local' }, { name: 'agent-hive', machine: 'wsl:Ubuntu-24.04' }];
const blocks = (machines: MachineStatus[], workspaces = WORKSPACES) => blocksOf({ machines, host: HOST }, workspaces);

test('local always has a block, a used distro has one, and an unused one is only a name, stopped or not checked', () => {
  const unused = (id: string, status: string): MachineStatus => ({ id, status, used: false, lacks: [] });
  const { blocks: shown, unused: names } = blocks([{ ...LOCAL, used: false }, UBUNTU, unused('wsl:Debian', 'not_checked'), unused('wsl:Arch', 'stopped')], [WORKSPACES[1]!]);
  expect(shown.map(({ id, workspaces, isDefault }) => ({ id, workspaces, isDefault }))).toEqual([
    { id: 'local', workspaces: [], isDefault: false }, { id: 'wsl:Ubuntu-24.04', workspaces: ['agent-hive'], isDefault: true },
  ]);
  expect(names).toEqual(['Debian', 'Arch']);
});

test('the versions are what was found, in one order, cut to their number', () => {
  const [local, ubuntu] = blocks([LOCAL, UBUNTU]).blocks;
  expect(local?.versions).toEqual([{ name: 'git', version: '2.52.0' }, { name: 'codex', version: '0.98.0' }]);
  expect(ubuntu?.versions).toEqual([{ name: 'node', version: '24.11.0' }, { name: 'git', version: '2.43.0' }, { name: 'gh', version: '2.97.0' }, { name: 'claude', version: '2.1.334' }]);
  expect(shortVersion('nightly')).toBe('nightly');
  expect(shortVersion(undefined)).toBeUndefined();
});

test.each<[string, Partial<MachineStatus>, string | undefined]>([
  ['ready', {}, undefined],
  ['an old node', { status: 'node_old' }, undefined],
  ['stopped', { status: 'stopped', tools: undefined, agents: undefined, lacks: [] }, 'settings.machines.stopped'],
  ['a helper that failed', { status: 'helper_failed' }, 'machine.status.unreachable'],
  ['ready with its tools not read', { tools: undefined }, 'settings.machines.unread'],
  ['a Node on its way', { status: 'node_downloading' }, 'machine.status.nodeDownloading'],
  ['a Node that failed', { status: 'node_failed' }, 'machine.status.nodeFailed'],
  ['on the Hive\'s Node', { hiveNode: '24.22.3' }, undefined],
])('the line of a distro: %s', (_name, change, key) => {
  const [block] = blocks([{ ...UBUNTU, ...change }]).blocks;
  expect(block?.line?.key).toBe(key);
});

test('a distro whose helper failed keeps what was read of it', () => {
  const [block] = blocks([{ ...UBUNTU, status: 'helper_failed' }]).blocks;
  expect(block?.versions).toHaveLength(4);
  expect(block?.lacks).toHaveLength(3);
});

test('the names and who uses each machine', () => {
  const [local, ubuntu] = blocks([LOCAL, UBUNTU]).blocks;
  expect([machineName('local'), machineName('wsl:Ubuntu-24.04')]).toEqual(['Windows', 'Ubuntu-24.04']);
  expect(usersOf(local!)).toBe('core-api and the local terminal');
  expect(usersOf({ ...local!, workspaces: [] })).toBe('the local terminal');
  expect(usersOf(ubuntu!)).toBe('agent-hive · the default distro');
  expect([toolName('git', 'local'), toolName('git', 'wsl:Debian'), toolName('node', 'wsl:Debian'), toolName('gh', 'local')]).toEqual(['Git for Windows', 'git', 'Node 24', 'gh']);
});

test('the hint of each lack, in English', () => {
  const [local, ubuntu] = blocks([LOCAL, { ...UBUNTU, tools: UBUNTU.tools?.map((tool) => (tool.tool === 'node' ? { ...tool, version: 'v20.19.0' } : tool)) }]).blocks;
  const nobody = { ...local!, workspaces: [] };
  expect(hintOf(lack('git', 'blocking'), local!)).toBe("without it these do not work: core-api, the local terminal, the agents on Windows and the editor's installs");
  expect(hintOf(lack('git'), nobody)).toBe("optional · for the local terminal, the agents on Windows and the editor's installs");
  expect(hintOf(lack('claude'), local!)).toBe('optional · for stages of core-api that use claude');
  expect(hintOf(lack('claude'), nobody)).toBe('optional · for stages that use claude');
  expect(hintOf(lack('codex', 'blocking'), local!)).toBe('stages of core-api use codex and do not start without it');
  expect(hintOf(lack('gh'), local!)).toBe('optional · for PRs of core-api on GitHub');
  expect(hintOf(lack('glab'), nobody)).toBe('optional · for PRs on GitLab');
  expect(hintOf(lack('git', 'blocking'), ubuntu!)).toBe('no task of agent-hive starts without it');
  expect(hintOf(lack('node', 'blocking'), ubuntu!)).toBe('no task of agent-hive starts without it · the distro has 20.19.0');
  expect(hintOf(lack('node'), ubuntu!)).toBe('optional · for the language servers that come from npm');
  expect(hintOf(lack('claude', 'blocking', 'login'), ubuntu!)).toBe('not logged in: run claude inside Ubuntu-24.04 and log in');
  expect(hintOf(lack('gh', 'optional', 'login'), ubuntu!)).toBe('optional · not logged in: run gh auth login inside Ubuntu-24.04');
});

test('the drawn hints in Portuguese, with one workspace or two', () => {
  setLanguage('pt');
  const two = [...WORKSPACES, { name: 'site', machine: 'local' }];
  const [local, ubuntu] = blocks([LOCAL, UBUNTU], two).blocks;
  expect(usersOf(local!)).toBe('core-api, site e o terminal local');
  expect(hintOf(lack('claude'), local!)).toBe('opcional · para etapas de core-api e site que usam o claude');
  expect(hintOf(lack('git', 'blocking'), local!)).toBe('sem ele não funcionam core-api, site, o terminal local, os agentes no Windows e as instalações do editor');
  expect(hintOf(lack('node'), ubuntu!)).toBe('opcional · para os language servers que vêm do npm');
  expect(hintOf(lack('gh'), ubuntu!)).toBe('opcional · para PRs de agent-hive no GitHub');
});
