import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MACHINE_NEEDS, needLine, needRefusal, placeRefusal, stoppedRefusal } from '../src/machine-refusals.js';
import { unavailableMachine } from '../src/machines.js';
import { fakeMachine } from './fake-machine.js';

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
