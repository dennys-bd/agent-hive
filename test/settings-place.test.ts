import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MachineFor } from '../src/machine.js';
import { unavailableMachine } from '../src/machines.js';
import { type PlaceDeps, placeWorkspaces } from '../src/settings-place.js';
import type { SettingsBody, Workspace } from '../src/types.js';
import type { WslFacts } from '../src/workspace-place.js';
import { fakeWsl, statsOf } from './fake-machine.js';
import { workspacesAt } from './fakes.js';

// #1326: the save's step, on win32 whatever the lane: the platform, the WSL facts and the machines are all given
const FACTS: WslFacts = { wsl: true, distros: ['Ubuntu', 'Debian'], defaultDistro: 'Ubuntu' };
const NO_WSL: WslFacts = { wsl: false, distros: [] };
const UNC = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo';
const ubuntu = fakeWsl('Ubuntu', { info: { platform: 'linux', homedir: '/home/me' }, fs: { stat: async () => statsOf('folder') } });
const machineFor: MachineFor = ({ machine = 'local' }) => (machine === 'wsl:Ubuntu' ? ubuntu : unavailableMachine(machine, 'stopped'));

const at = (name: string, path: string, machine: string): Workspace => ({ ...workspacesAt(path)[0], name, machine });
const row = (name: string, path: string, machine?: string) => ({ ...workspacesAt(path)[0], name, machine }); // an undefined machine is an absent one

interface Given extends Partial<Pick<PlaceDeps, 'platform' | 'saved' | 'language' | 'machineFor'>> { known?: WslFacts; renames?: unknown }
/** What the step answers for these rows, malformed ones included: the body it hands on or the refusal, and how many times the facts were read. */
async function place(rows: unknown, { known = FACTS, renames, ...deps }: Given = {}) {
  let reads = 0;
  const facts = async (): Promise<WslFacts> => { reads += 1; return known; };
  const body = { prefix: 'HIVE', workspaces: rows, ...(renames === undefined ? {} : { workspaceRenames: renames }) } as Partial<SettingsBody>;
  const answer = await placeWorkspaces(body, { platform: 'win32', saved: [], language: 'en', facts, machineFor, ...deps });
  const refusal = 'refusal' in answer ? answer.refusal : undefined;
  const sent = 'body' in answer ? answer.body : undefined;
  return { reads, refusal, sent, body };
}
const storedOf = (sent: Partial<SettingsBody> | undefined): unknown[] | undefined => sent?.workspaces?.map((w) => [w.name, w.machine, w.path]);
/** The same for well-formed rows, with what each is stored as: [name, machine, path]. */
async function placedAs(rows: ReturnType<typeof row>[], given?: Given) {
  const answer = await place(rows, given);
  return { ...answer, stored: storedOf(answer.sent) };
}
const codeOf = async (rows: unknown, given?: Given): Promise<unknown[]> => {
  const { refusal } = await place(rows, given);
  return [refusal?.status, refusal?.code];
};

test('a new workspace is stored on the machine of its folder (#1326)', async () => {
  const cases: [string, string | undefined, string, string][] = [
    [UNC, undefined, 'wsl:Ubuntu', '/home/me/repo'],
    ['\\\\wsl$\\Ubuntu\\home\\me\\repo', undefined, 'wsl:Ubuntu', '/home/me/repo'],
    ['/home/me/repo', undefined, 'wsl:Ubuntu', '/home/me/repo'],
    ['/home/me/repo', 'local', 'wsl:Ubuntu', '/home/me/repo'],
    ['C:\\code\\repo', undefined, 'local', 'C:\\code\\repo'],
    [UNC, 'local', 'local', UNC],
    ['~/repo', undefined, 'wsl:Ubuntu', '/home/me/repo'],
    ['~', undefined, 'wsl:Ubuntu', '/home/me'],
  ];
  for (const [path, machine, ...stored] of cases) assert.deepEqual((await placedAs([row('api', path, machine)])).stored, [['api', ...stored]], `${path} ${machine}`);
});

test('a folder the rule refuses is a 400 with its code and a line that starts with the workspace (#1326)', async () => {
  const noDefault = await place([row('api', '/x')], { known: { wsl: true, distros: ['Ubuntu'] } });
  assert.deepEqual(noDefault.refusal, { status: 400, code: 'no_default_distro', message: 'api: the path does not say its distro, and WSL\'s default could not be read: use \\\\wsl.localhost\\<distro>\\…' });
  const unknown = await place([row('api', '\\\\wsl$\\Arch\\x')], { language: 'pt' });
  assert.deepEqual(unknown.refusal, { status: 400, code: 'unknown_distro', message: 'api: a distro Arch não existe neste computador · instaladas: Ubuntu, Debian' });
  assert.deepEqual(await codeOf([row('api', '\\\\wsl$\\Ubuntu\\..\\x')]), [400, 'bad_folder']);
  assert.deepEqual(await codeOf([row('api', '\\\\wsl$\\Ubuntu\\a?b', 'local')]), [400, 'bad_folder']);
  assert.deepEqual(await codeOf([row('api', '  ')]), [400, 'no_folder']);
});

test('with no WSL a distro\'s folder is not a Windows folder, in a line that names neither WSL nor a distro (#1326)', async () => {
  for (const path of ['/x', '~/x', UNC]) {
    for (const language of ['en', 'pt'] as const) {
      const { refusal } = await place([row('api', path)], { known: NO_WSL, language });
      assert.deepEqual([refusal?.status, refusal?.code], [400, 'not_windows_folder']);
      assert.match(refusal?.message ?? '', /C:\\dev\\api/);
      assert.doesNotMatch(refusal?.message ?? '', /wsl|distro/i);
    }
  }
});

test('the body\'s own language wins over the Hive\'s when it is one (#1326)', async () => {
  const say = async (language: unknown) => {
    const body = { language, workspaces: [row('api', '')] } as Partial<SettingsBody>;
    const answer = await placeWorkspaces(body, { platform: 'win32', saved: [], language: 'en', facts: async () => FACTS, machineFor });
    return 'refusal' in answer ? answer.refusal.message : undefined;
  };
  assert.deepEqual([await say('pt'), await say('xx'), await say(undefined)], ['api: escolha uma pasta', 'api: choose a folder', 'api: choose a folder']);
});

test('the facts are read once, and only for a row that needs them: never for an unchanged workspace, a drive path or a new row already on its distro (#1326)', async () => {
  const saved = [at('site', '/home/me/site', 'wsl:Debian'), at('unc', UNC, 'local')];
  const kept = await placedAs([row('site', '/home/me/site'), row('unc', UNC, 'local')], { saved });
  assert.deepEqual([kept.stored, kept.reads], [[['site', 'wsl:Debian', '/home/me/site'], ['unc', 'local', UNC]], 0], 'Debian is stopped, and nothing asks it');
  assert.deepEqual((await placedAs([row('site', ' /home/me/site ')], { saved })).stored, [['site', 'wsl:Debian', '/home/me/site']], 'unchanged but for its spaces: the saved path');
  assert.equal((await place([row('api', 'C:\\api')])).reads, 0);
  assert.deepEqual((await placedAs([row('api', '/x', 'wsl:Gone')])).stored, [['api', 'wsl:Gone', '/x']], 'the save\'s machine check answers for it');
  assert.equal((await place([row('api', '/x', 'wsl:Gone')])).reads, 0);
  assert.equal((await place([row('a', '/a'), row('b', '/b'), row('c', 'C:\\c')])).reads, 1);
});

const LOCKED = 'a saved workspace cannot move to another machine, and this one runs on';
const THERE = 'choose a folder there, or create another workspace for this one';

test('a saved workspace sent with another machine or another machine\'s folder is refused, renamed or not (#1326)', async () => {
  const saved = [at('win', 'C:\\api', 'local'), at('lin', '/home/me/lin', 'wsl:Ubuntu')];
  const moves: [string, string, string | undefined][] = [
    ['win', 'C:\\api', 'wsl:Ubuntu'], ['win', '/home/me/api', undefined], ['win', '/home/me/api', 'local'], ['win', '~/api', 'local'],
    ['win', UNC, undefined], ['win', UNC, 'local'], ['win', '\\\\wsl$\\Arch\\x', 'local'],
    ['lin', '/home/me/lin', 'local'], ['lin', '/home/me/lin', 'wsl:Debian'], ['lin', 'C:\\api', undefined], ['lin', 'C:\\api', 'wsl:Ubuntu'], ['lin', '\\\\wsl$\\Debian\\home', undefined],
  ];
  for (const [name, path, machine] of moves) {
    const where = name === 'win' ? 'Windows' : 'Ubuntu';
    const refusal = (as: string) => ({ status: 409, code: 'machine_locked', machine: name === 'win' ? 'local' : 'wsl:Ubuntu', message: `${as}: ${LOCKED} ${where}: ${THERE}` });
    assert.deepEqual((await place([row(name, path, machine)], { saved })).refusal, refusal(name), `${name} ${path} ${machine}`);
    assert.deepEqual((await place([row('new', path, machine)], { saved, renames: { [name]: 'new' } })).refusal, refusal('new'), `renamed: ${name} ${path} ${machine}`);
  }
  const noDefault = await codeOf([row('win', '/x')], { saved, known: { wsl: true, distros: ['Ubuntu'] } });
  assert.deepEqual(noDefault, [409, 'machine_locked'], 'a distro\'s folder either way');
  assert.deepEqual(await codeOf([row('win', '/x')], { saved, known: NO_WSL }), [400, 'not_windows_folder']);
});

test('a saved workspace takes another folder of its own machine, a new name, and a swap of names (#1326)', async () => {
  const saved = [at('win', 'C:\\api', 'local'), at('lin', '/home/me/lin', 'wsl:Ubuntu')];
  assert.deepEqual((await placedAs([row('win', 'D:\\api', 'local')], { saved })).stored, [['win', 'local', 'D:\\api']]);
  for (const path of ['/home/me/other', '~/other', '\\\\wsl$\\ubuntu\\home\\me\\other']) {
    const moved = await placedAs([row('lin', path)], { saved, known: NO_WSL });
    assert.deepEqual([moved.stored, moved.reads], [[['lin', 'wsl:Ubuntu', '/home/me/other']], 0], path);
  }
  const renamed = await placedAs([row('app', '/home/me/lin', 'wsl:Ubuntu')], { saved, renames: { lin: 'app' } });
  assert.deepEqual([renamed.stored, renamed.reads], [[['app', 'wsl:Ubuntu', '/home/me/lin']], 0]);
  const swapped = await placedAs([row('lin', 'C:\\api'), row('win', '/home/me/lin')], { saved, renames: { win: 'lin', lin: 'win' } });
  assert.deepEqual([swapped.stored, swapped.reads], [[['lin', 'local', 'C:\\api'], ['win', 'wsl:Ubuntu', '/home/me/lin']], 0]);
  const reused = await placedAs([row('app', 'C:\\api'), row('win', '/x')], { saved, renames: { win: 'app' } });
  assert.deepEqual(reused.stored, [['app', 'local', 'C:\\api'], ['win', 'wsl:Ubuntu', '/x']], 'a name renamed away is a new workspace\'s, which no lock holds');
});

test('a workspace saved on a UNC path takes another folder of the same distro and refuses one of another (#1326)', async () => {
  const saved = [at('unc', UNC, 'local')];
  const other = '\\\\wsl$\\UBUNTU\\home\\me\\other';
  assert.deepEqual((await placedAs([row('unc', other, 'local')], { saved })).stored, [['unc', 'local', other]]);
  assert.deepEqual((await placedAs([row('unc', 'C:\\api')], { saved })).stored, [['unc', 'local', 'C:\\api']]);
  assert.deepEqual(await codeOf([row('unc', '\\\\wsl$\\Debian\\home', 'local')], { saved }), [409, 'machine_locked']);
});

test('~ on a distro that does not answer is its 409, before anything else is placed (#1326)', async () => {
  const { refusal } = await place([row('api', '~/repo', 'wsl:Debian')]);
  assert.deepEqual(refusal, { status: 409, message: 'machine wsl:Debian is unavailable: stopped', code: 'machine_unavailable', machine: 'wsl:Debian', reason: 'stopped' });
});

test('a malformed list, row, path or machine goes on as it is for the parser to name; so does a body with no workspaces (#1326)', async () => {
  for (const rows of [undefined, 'x', [null], [{ name: 'a' }], [{ name: 3, path: '/x' }], [{ name: 'a', path: '/x', machine: 'ssh:x' }]]) {
    const { refusal, sent, body } = await place(rows);
    assert.equal(refusal, undefined);
    assert.deepEqual(sent, body, JSON.stringify(rows));
  }
});

test('off win32 the body goes on untouched, and only a bad workspaceRenames is refused; with no saved file the map is ignored (#1326)', async () => {
  const saved = [at('site', '/home/me/site', 'local')];
  const rows = [row('site', '~/x', 'wsl:Gone')];
  const passed = await place(rows, { platform: 'darwin', saved });
  assert.equal(passed.sent, passed.body);
  assert.equal(passed.reads, 0);
  const bad = await place(rows, { platform: 'darwin', saved, renames: { nope: 'site' } });
  assert.deepEqual(bad.refusal, { status: 400, message: 'workspaceRenames: nope is not a saved workspace' });
  assert.equal((await place([row('api', 'C:\\api')], { saved: undefined, renames: ['x'] })).refusal, undefined);
});

test('a ~ folder waits for its distro before its home is asked (#1314)', async () => {
  let waits = 0;
  const waiting = { ...ubuntu, whenReady: async () => { waits += 1; } };
  const { stored } = await placedAs([row('api', '~/repo')], { machineFor: () => waiting });
  assert.deepEqual([stored, waits], [[['api', 'wsl:Ubuntu', '/home/me/repo']], 1]);
});
