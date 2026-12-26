import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installRefusal, type InstallHost, MACHINE_NEEDS, needLine, needRefusal, placeRefusal, stoppedRefusal } from '../src/machine-refusals.js';
import { unavailableMachine } from '../src/machines.js';
import { MachineError } from '../src/machine.js';
import type { InstallTarget } from '../src/types.js';
import { fakeMachine, fakeWsl } from './fake-machine.js';

const NO_SHELL = fakeMachine({ info: { shell: undefined } });
const WITH_SHELL = fakeMachine({ info: { shell: '/bin/sh' } });
const FOLDER = '/home/u/site'; // missing on every lane: a stat that fails only as missing refuses nothing

test('a local machine with no shell needs Git for Windows, in both languages; one with a shell needs nothing (#1320)', () => {
  assert.equal(needLine(NO_SHELL, 'hive', 'en'), 'hive needs Git for Windows: https://gitforwindows.org');
  assert.equal(needLine(NO_SHELL, 'hive', 'pt'), 'hive precisa do Git for Windows: https://gitforwindows.org');
  assert.equal(needLine(WITH_SHELL, 'hive', 'en'), undefined);
  assert.deepEqual(needRefusal(NO_SHELL, 'hive', 'en'), {
    status: 409, message: 'hive needs Git for Windows: https://gitforwindows.org', code: MACHINE_NEEDS, machine: 'local',
  });
  assert.equal(needRefusal(WITH_SHELL, 'hive', 'en'), undefined);
});

test('a distro has no need, and its info() is not read: an unavailable one throws there (#1320)', () => {
  assert.equal(needLine(unavailableMachine('wsl:X', 'node_missing'), 'hive', 'en'), undefined);
});

test('a distro without Node 24 is refused by its name and the workspace\'s, in both languages (#1320)', async () => {
  const lines = async (reason: string): Promise<(string | undefined)[]> => Promise.all((['en', 'pt'] as const).map(async (language) =>
    (await placeRefusal({ machine: unavailableMachine('wsl:X', reason), folder: FOLDER, workspace: 'site', language }))?.message));
  assert.deepEqual(await lines('node_missing'), ['Node 24 or later is missing in X, where site runs', 'falta o Node 24 ou mais novo em X, onde site roda']);
  assert.deepEqual(await lines('node_old'), ['Node is older than 24 in X, where site runs', 'o Node é mais antigo que o 24 em X, onde site roda']);
});

test('placeRefusal keeps the code, the machine and the reason; a reason it does not word keeps its text (#1320)', async () => {
  const refusal = (reason: string) => placeRefusal({ machine: unavailableMachine('wsl:X', reason), folder: FOLDER, workspace: 'site', language: 'en' });
  assert.deepEqual(await refusal('node_old'), {
    status: 409, message: 'Node is older than 24 in X, where site runs', code: 'machine_unavailable', machine: 'wsl:X', reason: 'node_old',
  });
  assert.equal((await refusal('helper_failed'))?.message, 'machine wsl:X is unavailable: helper_failed');
});

test('what names the Git line\'s subject only: a Node line still names the workspace; a machine that can run refuses nothing (#1320)', async () => {
  const place = { folder: FOLDER, workspace: 'site', language: 'en', what: 'the local terminal' } as const;
  assert.equal((await placeRefusal({ ...place, machine: NO_SHELL }))?.message, 'the local terminal needs Git for Windows: https://gitforwindows.org');
  assert.equal((await placeRefusal({ ...place, machine: unavailableMachine('wsl:X', 'node_missing') }))?.message, 'Node 24 or later is missing in X, where site runs');
  assert.equal(await placeRefusal({ ...place, machine: WITH_SHELL }), undefined);
});

test('a stopped distro is refused with the command that starts it, in both languages; a running one is not (#1320)', async () => {
  const stopped = async (): Promise<boolean> => true;
  assert.deepEqual(await stoppedRefusal('wsl:X', 'site', 'en', stopped), {
    status: 409, message: 'X, where site runs, is stopped: run wsl -d X on Windows', code: 'machine_unavailable', machine: 'wsl:X', reason: 'stopped',
  });
  assert.equal((await stoppedRefusal('wsl:X', 'site', 'pt', stopped))?.message, 'X, onde site roda, está parada: rode wsl -d X no Windows');
  assert.equal(await stoppedRefusal('wsl:X', 'site', 'en', async () => false), undefined);
});

const hostWith = (hasTar: boolean, platform: NodeJS.Platform = 'win32'): InstallHost => ({
  platform, env: { SystemRoot: 'C:\\Windows' }, isFile: (file) => hasTar && file === 'C:\\Windows\\System32\\tar.exe',
});
const GO_SYNTAX: InstallTarget = { kind: 'syntax', id: 'vscode.go' };
const needsTar = (id: string): string => `${id} needs tar.exe, which comes with Windows 10 1803 or later: C:\\Windows\\System32\\tar.exe was not found`;
const needsGit = (id: string): string => `${id} needs Git for Windows: https://gitforwindows.org`;

test('on win32 an install is refused for what that item needs: tar.exe to unpack, Git for Windows for npm and go, nothing for a lone .gz (#1349)', () => {
  const linesOf = (target: InstallTarget): (string | undefined)[] => [
    installRefusal(NO_SHELL, target, 'en', hostWith(true)), installRefusal(NO_SHELL, target, 'en', hostWith(false)),
    installRefusal(WITH_SHELL, target, 'en', hostWith(true)), installRefusal(WITH_SHELL, target, 'en', hostWith(false)),
  ];
  assert.deepEqual(linesOf(GO_SYNTAX), [undefined, needsTar('vscode.go'), undefined, needsTar('vscode.go')]);
  assert.deepEqual(linesOf({ kind: 'server', id: 'tflint' }), [undefined, needsTar('tflint'), undefined, needsTar('tflint')]);
  assert.deepEqual(linesOf({ kind: 'server', id: 'taplo' }), [undefined, undefined, undefined, undefined]);
  for (const id of ['pyright', 'gopls'] as const) assert.deepEqual(linesOf({ kind: 'server', id }), [needsGit(id), needsGit(id), undefined, undefined], id);
});

test('the missing tar.exe is worded in Portuguese too; off win32 what only unpacks is never refused (#1349)', () => {
  assert.equal(installRefusal(WITH_SHELL, GO_SYNTAX, 'pt', hostWith(false)),
    'vscode.go precisa do tar.exe, que vem com o Windows 10 1803 ou mais novo: C:\\Windows\\System32\\tar.exe não foi encontrado');
  for (const platform of ['darwin', 'linux'] as const) {
    assert.equal(installRefusal(NO_SHELL, GO_SYNTAX, 'en', hostWith(false, platform)), undefined, platform);
    assert.equal(installRefusal(NO_SHELL, { kind: 'server', id: 'tflint' }, 'en', hostWith(false, platform)), undefined, platform);
  }
});

test('a Node of the Hive\'s that failed or is still coming is refused in words that name the distro and the workspace (#1314)', async () => {
  const lines = async (reason: string): Promise<(string | undefined)[]> => Promise.all((['en', 'pt'] as const).map(async (language) =>
    (await placeRefusal({ machine: unavailableMachine('wsl:X', reason), folder: FOLDER, workspace: 'site', language }))?.message));
  assert.deepEqual(await lines('node_failed'), [
    'Node could not be downloaded to X, where site runs: start again, or install Node 24 there',
    'não foi possível baixar o Node para X, onde site roda: inicie de novo ou instale o Node 24 nela',
  ]);
  const coming = ['the Hive is still bringing Node to X, where site runs', 'o Hive ainda está levando o Node para X, onde site roda'];
  assert.deepEqual([await lines('node_downloading'), await lines('node_needed')], [coming, coming]);
});

test('placeRefusal waits for the machine first, and a wait that fails is the refusal, with no call after it (#1314)', async () => {
  const calls: string[] = [];
  const stat = async (): Promise<never> => { calls.push('stat'); throw new Error('ENOENT'); };
  const place = { folder: FOLDER, workspace: 'site', language: 'en' } as const;
  const x = fakeWsl('X', { fs: { stat } });
  assert.equal(await placeRefusal({ ...place, machine: { ...x, whenReady: async () => { calls.push('wait'); } } }), undefined);
  assert.deepEqual(calls, ['wait', 'stat']);
  const failed = new MachineError('machine wsl:X is unavailable: node_failed', { code: MachineError.UNAVAILABLE, reason: 'node_failed' });
  const refused = await placeRefusal({ ...place, machine: { ...x, whenReady: async () => { throw failed; } } });
  assert.deepEqual([refused?.status, refused?.reason, calls.length], [409, 'node_failed', 2]);
  await assert.rejects(placeRefusal({ ...place, machine: { ...x, whenReady: async () => { throw new Error('a bug'); } } }), /a bug/);
});
