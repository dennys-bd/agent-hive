import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeOf, uncPathOf, type WslFacts } from '../src/workspace-place.js';

const FACTS: WslFacts = { wsl: true, distros: ['Ubuntu', 'Debian'], defaultDistro: 'Ubuntu' };
const MACHINES = [undefined, 'local', 'wsl:Debian'];

test('a WSL UNC folder is its distro\'s, by either host, separator or case, under the name wsl.exe lists (#1326)', () => {
  const stored = { machine: 'wsl:Ubuntu', path: '/home/me/repo' };
  for (const folder of ['\\\\wsl.localhost\\Ubuntu\\home\\me\\repo', '\\\\wsl$\\Ubuntu\\home\\me\\repo', '//wsl.localhost/Ubuntu/home/me/repo', '\\\\WSL.LocalHost\\UBUNTU\\home\\me\\repo', '  \\\\wsl$\\ubuntu\\home\\x\\..\\me\\repo\\ ']) {
    assert.deepEqual(placeOf(folder, undefined, FACTS), stored, folder);
    assert.deepEqual(placeOf(folder, 'wsl:Debian', FACTS), stored, `${folder}: the folder wins over the machine`);
  }
});

test('a WSL UNC folder with the local machine stays local with its text kept: the switch is off (#1326)', () => {
  const folder = '\\\\wsl$\\Ubuntu\\home\\me\\repo';
  assert.deepEqual(placeOf(folder, 'local', FACTS), { machine: 'local', path: folder });
});

test('a / or ~ folder goes to the default distro, or to the distro given; ~ is kept for the save to resolve (#1326)', () => {
  for (const path of ['/home/me/repo', '~/repo', '~', '/home/me/a:b']) {
    assert.deepEqual(placeOf(path, undefined, FACTS), { machine: 'wsl:Ubuntu', path });
    assert.deepEqual(placeOf(path, 'local', FACTS), { machine: 'wsl:Ubuntu', path });
    assert.deepEqual(placeOf(path, 'wsl:Debian', FACTS), { machine: 'wsl:Debian', path });
  }
  for (const path of ['/x', '~/x']) {
    assert.deepEqual(placeOf(path, undefined, { wsl: true, distros: ['Ubuntu'] }).problem, { code: 'no_default_distro' });
  }
});

test('any other folder is local, whatever machine is given (#1326)', () => {
  for (const path of ['C:\\code\\repo', 'C:/code/repo', '\\\\server\\share\\repo', 'relative']) {
    for (const machine of MACHINES) assert.deepEqual(placeOf(path, machine, FACTS), { machine: 'local', path });
  }
});

test('a UNC folder that climbs out, names no listed distro or holds a character Windows forbids is refused, kept local or not (#1326)', () => {
  const bad = ['..\\etc', 'a\\..\\..\\etc', ...['"', '<', '>', '|', '?', '*', ':', '\u0001'].map((c) => `home\\a${c}b`)];
  for (const machine of [undefined, 'local']) {
    for (const rest of bad) assert.deepEqual(placeOf(`\\\\wsl$\\Ubuntu\\${rest}`, machine, FACTS).problem, { code: 'bad_folder' }, rest);
    assert.deepEqual(placeOf('\\\\wsl.localhost\\', machine, FACTS).problem, { code: 'bad_folder' });
    assert.deepEqual(placeOf('\\\\wsl.localhost\\Arch\\home', machine, FACTS).problem, { code: 'unknown_distro', distro: 'Arch', installed: ['Ubuntu', 'Debian'] });
  }
  assert.deepEqual(placeOf('~bob/x', undefined, FACTS).problem, { code: 'bad_folder' }, 'another user\'s home');
});

test('with no WSL a /, ~ or WSL UNC folder is not a Windows folder, whatever machine is given; a drive path is local (#1326)', () => {
  const none: WslFacts = { wsl: false, distros: [] };
  for (const machine of MACHINES) {
    for (const path of ['/x', '~/x', '\\\\wsl.localhost\\Ubuntu\\x']) assert.deepEqual(placeOf(path, machine, none).problem, { code: 'not_windows_folder' });
  }
  assert.deepEqual(placeOf('C:\\x', undefined, none), { machine: 'local', path: 'C:\\x' });
});

test('off Windows every folder comes back as given; an empty one is no folder anywhere (#1326)', () => {
  for (const path of ['/x', '~/x', 'C:\\x', '\\\\wsl$\\Ubuntu\\x']) assert.deepEqual(placeOf(path, undefined, { distros: [] }), { machine: 'local', path });
  for (const facts of [FACTS, { distros: [] }]) assert.deepEqual(placeOf('  ', undefined, facts), { machine: 'local', path: '', problem: { code: 'no_folder' } });
});

test('uncPathOf answers undefined, never a throw, for what Windows cannot name (#1326)', () => {
  assert.equal(uncPathOf('Ubuntu', '/home/me'), '\\\\wsl.localhost\\Ubuntu\\home\\me');
  for (const path of ['~/x', 'home', '/a:b', '/a\\b']) assert.equal(uncPathOf('Ubuntu', path), undefined, path);
  assert.equal(uncPathOf('-x', '/a'), undefined);
});
