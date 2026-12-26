import { test } from 'node:test';
import assert from 'node:assert/strict';
import { languageDef } from '../src/languages.js';
import {
  attentionCount, detectionOf, emptyOn, inMachinesOrder, isInstalledLanguage, languageStatus, listOf, type MachineRead, machinesInUse, matchesLanguage, type PageInstalls, type Servers, shownLanguages, summaryOf,
  toggleScope, withInstallEvent,
} from '../src/ui/lib/settings-languages.js';
import { type EditorInstalls, type InstallState, SERVER_IDS, SYNTAX_IDS } from '../src/types.js';

const ABSENT: InstallState = { state: 'absent' };
const DONE: InstallState = { state: 'installed', version: '1.2.3' };
const servers = (patch: Partial<Servers> = {}): Servers => ({ ...Object.fromEntries(SERVER_IDS.map((id) => [id, ABSENT])), ...patch }) as Servers;
const syntaxes = (patch: Partial<EditorInstalls['syntaxes']> = {}): EditorInstalls['syntaxes'] => ({ ...Object.fromEntries(SYNTAX_IDS.map((id) => [id, ABSENT])), ...patch }) as EditorInstalls['syntaxes'];
const on = (id: MachineRead['id'], patch: Partial<Servers> = {}): MachineRead => ({ id, read: 'read', servers: servers(patch) });
const STOPPED: MachineRead = { id: 'wsl:Ubuntu', read: 'refused', reason: 'stopped' };
const pageOf = (...machines: MachineRead[]): PageInstalls => ({ syntaxes: syntaxes(), machines });
const installs = (patch: { servers?: Partial<Servers>; syntaxes?: Partial<EditorInstalls['syntaxes']> } = {}): PageInstalls => ({ syntaxes: syntaxes(patch.syntaxes), machines: [on('local', patch.servers)] });
const name = (id: string): string => ({ typescript: 'TypeScript e JavaScript', python: 'Python', cpp: 'C e C++' } as Record<string, string>)[id] ?? id;

test('a language\'s status word, most urgent first: installing › failed › requires › update (#780)', () => {
  const python = languageDef('python');
  assert.equal(languageStatus(python, installs()), undefined);
  assert.deepEqual(languageStatus(python, installs({ servers: { pyright: { state: 'installed', version: '1', latest: '2' } } })), { kind: 'update' });
  assert.deepEqual(languageStatus(python, installs({ servers: { pyright: { state: 'requires', tool: 'node' } }, syntaxes: { 'vscode.python': { state: 'failed', version: '1', step: 'download', log: 'x' } } })), { kind: 'failed' });
  assert.deepEqual(languageStatus(python, installs({ servers: { pyright: { state: 'installing', percent: 5 } }, syntaxes: { 'vscode.python': { state: 'failed', version: '1', step: 'download', log: 'x' } } })), { kind: 'installing' });
  assert.equal(attentionCount(installs({ servers: { pyright: { state: 'requires', tool: 'node' } } })), 1);
});

test('installed means a builtin syntax, or an installed syntax or server; the summary lists the server and the formatters found (#780)', () => {
  assert.equal(isInstalledLanguage(languageDef('typescript'), installs()), true);
  assert.equal(isInstalledLanguage(languageDef('python'), installs()), false);
  const done = installs({ servers: { pyright: { state: 'installed', version: '1.2.3' } } });
  assert.equal(isInstalledLanguage(languageDef('python'), done), true);
  assert.deepEqual(summaryOf(languageDef('python'), done, [{ id: 'ruff', found: ['hive'] }, { id: 'black', found: [] }]), { server: { id: 'pyright', place: { kind: 'everywhere' } }, formatters: ['ruff'] });
});

test('the filter matches name, extension, server, syntax package and formatter, accents and case aside; the toggle narrows (#780)', () => {
  assert.equal(matchesLanguage(languageDef('typescript'), 'TypeScript e JavaScript', 'TYPÉSCRIPT'), true);
  assert.equal(matchesLanguage(languageDef('rust'), 'Rust', '.rs'), true);
  assert.equal(matchesLanguage(languageDef('python'), 'Python', 'pyright'), true);
  assert.equal(matchesLanguage(languageDef('python'), 'Python', 'ruff'), true);
  assert.equal(matchesLanguage(languageDef('python'), 'Python', 'clangd'), false);
  assert.deepEqual(shownLanguages('c++', 'all', installs(), name).map((d) => d.id), ['cpp']);
  assert.deepEqual(shownLanguages('', 'attention', installs({ servers: { gopls: { state: 'requires', tool: 'go' } } }), name).map((d) => d.id), ['go']);
  assert.ok(shownLanguages('', 'installed', installs(), name).every((d) => d.syntax === 'builtin'));
});

test('toggleScope: unticking one from all gives the list without it; a list keeps the workspaces\' order; ticking every one stays a list (#780)', () => {
  const names = ['hive', 'web', 'api'];
  assert.deepEqual(toggleScope('all', 'web', false, names), ['hive', 'api']);
  assert.deepEqual(toggleScope(['api'], 'hive', true, names), ['hive', 'api']);
  assert.deepEqual(toggleScope(['hive', 'api'], 'web', true, names), ['hive', 'web', 'api']);
  assert.deepEqual(toggleScope(['hive'], 'hive', false, names), []);
});

test('detectionOf: found in the scope\'s workspaces, not found, or off everywhere for empty chips; listOf joins with and (#780)', () => {
  assert.deepEqual(detectionOf({ id: 'ruff', found: ['hive', 'web'] }, ['web']), { kind: 'found', workspaces: ['web'] });
  assert.deepEqual(detectionOf({ id: 'ruff', found: ['hive'] }, ['web']), { kind: 'notFound' });
  assert.deepEqual(detectionOf({ id: 'ruff', found: ['hive'] }, []), { kind: 'off' });
  assert.deepEqual(detectionOf(undefined, 'all'), { kind: 'unknown' });
  assert.deepEqual([listOf(['a'], 'e'), listOf(['a', 'b', 'c'], 'e')], ['a', 'a, b e c']);
});

test('withInstallEvent replaces one item\'s state on its own machine, and none on a machine that is not read (#780, #1350)', () => {
  const page = pageOf(on('local'), on('wsl:Debian'), STOPPED);
  const syntax = withInstallEvent(page, { kind: 'syntax', id: 'vscode.go', machine: 'local', state: { state: 'installing', percent: 40 } });
  assert.deepEqual(syntax.syntaxes?.['vscode.go'], { state: 'installing', percent: 40 });
  assert.deepEqual(syntax.machines, page.machines);
  const server = withInstallEvent(page, { kind: 'server', id: 'gopls', machine: 'wsl:Debian', state: DONE });
  assert.deepEqual(server.machines, [on('local'), on('wsl:Debian', { gopls: DONE }), STOPPED]);
  for (const machine of ['wsl:Ubuntu', 'wsl:Other'] as const) assert.deepEqual(withInstallEvent(page, { kind: 'server', id: 'gopls', machine, state: DONE }), page);
});

test('the machines in use are the saved workspaces\', local first and once each; none is local alone (#1350)', () => {
  assert.deepEqual(machinesInUse([{ machine: 'wsl:Ubuntu' }, { machine: 'local' }, { machine: 'wsl:Ubuntu' }, { machine: 'wsl:Debian' }]), ['local', 'wsl:Ubuntu', 'wsl:Debian']);
  assert.deepEqual(machinesInUse([{ machine: 'wsl:Ubuntu' }]), ['wsl:Ubuntu']);
  assert.deepEqual(machinesInUse([]), ['local']);
});

test('the lines take the order of the machines\' answer; a distro it lacks goes last, and with no answer nothing moves (#1350)', () => {
  const lines = [{ id: 'local' as const }, { id: 'wsl:Gone' as const }, { id: 'wsl:Ubuntu' as const }, { id: 'wsl:Debian' as const }];
  assert.deepEqual(inMachinesOrder(lines, [{ id: 'local' }, { id: 'wsl:Debian' }, { id: 'wsl:Ubuntu' }]).map((l) => l.id), ['local', 'wsl:Debian', 'wsl:Ubuntu', 'wsl:Gone']);
  assert.deepEqual(inMachinesOrder(lines, undefined), lines);
});

test('the status word is the most urgent over the read machines; an unread one counts nowhere, and a language counts once (#1350)', () => {
  const go = languageDef('go');
  const both = pageOf(on('local', { gopls: { state: 'requires', tool: 'go' } }), on('wsl:Debian', { gopls: { state: 'failed', version: '1', step: 'go install', log: 'x' } }));
  assert.deepEqual(languageStatus(go, both), { kind: 'failed' });
  assert.equal(attentionCount(both), 1);
  assert.equal(isInstalledLanguage(go, pageOf(on('local'), on('wsl:Debian', { gopls: DONE }))), true);
  const unread = pageOf(on('local'), STOPPED, { id: 'wsl:Debian', read: 'reading' });
  assert.deepEqual([languageStatus(go, unread), attentionCount(unread), isInstalledLanguage(go, unread)], [undefined, 0, false]);
});

test('the summary says where the server is only when read machines differ (#1350)', () => {
  const python = languageDef('python');
  const placeOn = (...machines: MachineRead[]) => summaryOf(python, pageOf(...machines)).server?.place;
  const has = { pyright: DONE };
  assert.deepEqual(placeOn(on('local', has), on('wsl:Debian', has)), { kind: 'everywhere' });
  assert.deepEqual(placeOn(on('local', has), STOPPED), { kind: 'everywhere' });
  assert.deepEqual(placeOn(on('local'), on('wsl:Debian', has)), { kind: 'only', machine: 'wsl:Debian' });
  assert.deepEqual(placeOn(on('local', has), on('wsl:Debian', has), on('wsl:Ubuntu')), { kind: 'some', n: 2, total: 3 });
  assert.equal(placeOn(on('local'), on('wsl:Debian')), undefined);
});

test('nothing installed names the read machines while one is unread, for a language with a server (#1350)', () => {
  const python = languageDef('python');
  assert.equal(emptyOn(python, pageOf(on('local'), on('wsl:Debian'))), undefined);
  assert.deepEqual(emptyOn(python, pageOf(on('local'), STOPPED)), ['local']);
  assert.deepEqual(emptyOn(python, pageOf(STOPPED)), []);
  assert.equal(emptyOn(languageDef('dart'), pageOf(on('local'), STOPPED)), undefined);
  assert.equal(emptyOn(python, pageOf({ id: 'local', read: 'reading' })), undefined);
});
