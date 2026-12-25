import { expect, test } from 'vitest';
import { emptyWorkspace, type WorkspaceDraft } from '@/lib/settings-form';
import { edited, isPlaceHeld, machineOf, placed, turned, uncOf } from '@/lib/workspace-row';
import type { WslFacts } from '../../src/workspace-place';

// #1327: a workspace's row and its folder, over the rule of workspace-place.ts
const FACTS: WslFacts = { wsl: true, distros: ['Ubuntu', 'Debian'], defaultDistro: 'Debian' };
const NO_WSL: WslFacts = { wsl: false, distros: [] };
const unc = (distro: string, rest: string, host = 'wsl.localhost'): string => `\\\\${host}\\${distro}\\${rest}`;
const UNC = unc('Ubuntu', 'home\\me\\api');

const fresh = (): WorkspaceDraft => emptyWorkspace();
const typed = (path: string, row = fresh(), facts: WslFacts | undefined = FACTS): WorkspaceDraft => placed(edited(row, path), undefined, facts);
const placeIn = ({ machine, path }: WorkspaceDraft) => ({ machine, path });
const savedRow = (machine: string, path: string, name = 'api'): WorkspaceDraft => ({ ...emptyWorkspace(), name, savedName: 'api', machine, path });
const retyped = (machine: string, was: string, path: string, facts: WslFacts | undefined = FACTS, name = 'api'): WorkspaceDraft =>
  placed(edited(savedRow(machine, was, name), path), { machine, path: was }, facts);

test('a UNC path by either host goes to its distro with the distro\'s path, and an edit of that path keeps the distro', () => {
  for (const host of ['wsl.localhost', 'wsl$']) {
    const row = typed(unc('Ubuntu', 'home\\me\\api', host));
    expect(placeIn(row)).toEqual({ machine: 'wsl:Ubuntu', path: '/home/me/api' });
    expect(placeIn(typed('/home/me/web', row))).toEqual({ machine: 'wsl:Ubuntu', path: '/home/me/web' });
  }
});

test('a Windows path after a distro\'s is local, and a / path after that is the default distro\'s, kept as local', () => {
  const windows = typed('C:\\dev\\api', typed(UNC));
  expect(placeIn(windows)).toEqual({ machine: 'local', path: 'C:\\dev\\api' });
  const back = typed('/home/me/api', windows);
  expect(placeIn(back)).toEqual({ machine: 'local', path: '/home/me/api' });
  expect(machineOf(back, FACTS)).toBe('wsl:Debian');
});

test('turned off, the row holds the UNC path and local, placing it again changes nothing, and turned on it has its path back', () => {
  const on = typed(UNC);
  const off = turned(on, false, FACTS);
  expect(placeIn(off)).toEqual({ machine: 'local', path: UNC });
  expect(machineOf(off, FACTS)).toBe('local');
  expect(placed(off, undefined, FACTS)).toBe(off);
  expect(placeIn(turned(off, true, FACTS))).toEqual(placeIn(on));
});

test('an edit of a turned-off UNC path lets the folder decide again', () => {
  const again = edited(turned(typed(UNC), false, FACTS), unc('Ubuntu', 'home\\me\\web'));
  expect(again.machine).toBeUndefined();
  expect(placeIn(placed(again, undefined, FACTS))).toEqual({ machine: 'wsl:Ubuntu', path: '/home/me/web' });
});

test('a folder Windows cannot name has no UNC path, so turning it off changes nothing', () => {
  for (const path of ['~/repo', '/home/me/a\\b']) {
    const row = typed(path);
    expect(uncOf(row, FACTS)).toBeUndefined();
    expect(turned(row, false, FACTS)).toBe(row);
  }
});

test('each refusal of the rule lands in problem, holds the save, and goes on an edit', () => {
  const CASES: [string, WslFacts, object][] = [
    [unc('Arch', 'home'), FACTS, { code: 'unknown_distro', distro: 'Arch', installed: ['Ubuntu', 'Debian'] }],
    ['/home/me', { wsl: true, distros: ['Ubuntu'] }, { code: 'no_default_distro' }],
    [unc('Ubuntu', '..\\etc'), FACTS, { code: 'bad_folder' }],
  ];
  for (const [path, facts, problem] of CASES) {
    const row = typed(path, fresh(), facts);
    expect(row.problem).toEqual(problem);
    expect(row.path).toBe(path);
    expect(placed(row, undefined, facts)).toBe(row);
    expect(isPlaceHeld([row])).toBe(true);
    expect(edited(row, `${path}x`)).not.toHaveProperty('problem');
  }
});

test('the save is held by an empty folder on every system, and by nothing else without a problem', () => {
  expect(isPlaceHeld([{ ...fresh(), path: '  ' }])).toBe(true);
  expect(isPlaceHeld([typed(UNC), typed('C:\\dev\\api')])).toBe(false);
});

test('an emptied new row goes back to local', () => {
  expect(placeIn(typed('', typed(UNC)))).toEqual({ machine: 'local', path: '' });
});

test('without facts no row is placed: a UNC one has no machine, and typed over it is local', () => {
  const row = edited(fresh(), UNC);
  expect(placed(row, undefined, undefined)).toBe(row);
  expect(row.machine).toBeUndefined();
  expect(machineOf(row, undefined)).toBe('local');
  expect(edited(row, '/srv/api').machine).toBe('local');
});

test('the shown machine follows the text before the row is placed', () => {
  expect(machineOf(edited(typed(UNC), 'C:\\dev'), FACTS)).toBe('local');
  expect(machineOf(edited(fresh(), UNC), FACTS)).toBe('wsl:Ubuntu');
});

test('a saved row: its own path is never judged, even on a distro that is gone', () => {
  const row = savedRow('wsl:Gone', '/home/me/api');
  expect(placed(row, { machine: 'wsl:Gone', path: '/home/me/api' }, FACTS)).toBe(row);
  expect(retyped('wsl:Gone', '/home/me/api', '/home/me/api').problem).toBeUndefined();
});

test('a saved row refuses another machine\'s folder, renamed or not, and keeps its machine', () => {
  for (const name of ['api', 'renamed']) {
    const row = retyped('wsl:Ubuntu', '/home/me/api', 'C:\\dev\\api', FACTS, name);
    expect(row.problem).toEqual({ code: 'moved' });
    expect(row.machine).toBe('wsl:Ubuntu');
  }
  expect(retyped('local', 'C:\\dev\\api', '/home/me/api').problem).toEqual({ code: 'moved' });
});

test('a saved row takes its own distro\'s UNC path as the distro\'s path, and one saved off on a UNC path another folder of that distro', () => {
  expect(placeIn(retyped('wsl:Ubuntu', '/home/me/api', unc('Ubuntu', 'home\\me\\web')))).toEqual({ machine: 'wsl:Ubuntu', path: '/home/me/web' });
  const off = retyped('local', UNC, unc('Ubuntu', 'home\\me\\web'));
  expect(placeIn(off)).toEqual({ machine: 'local', path: unc('Ubuntu', 'home\\me\\web') });
  expect(off.problem).toBeUndefined();
});

test('with no WSL a distro\'s folder is not a Windows folder, and a row saved on a distro is not judged', () => {
  for (const path of ['/x', '~/x', UNC]) expect(typed(path, fresh(), NO_WSL).problem).toEqual({ code: 'not_windows_folder' });
  expect(retyped('local', 'C:\\dev\\api', '/x', NO_WSL).problem).toEqual({ code: 'not_windows_folder' });
  expect(retyped('wsl:Ubuntu', '/home/me/api', '/home/me/web', NO_WSL).problem).toBeUndefined();
});
