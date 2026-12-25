// The Windows installer's script (#1351), read as text: NSIS cannot import src/, so what it repeats is compared here. That it compiles is
// package-win.yml's to prove, and its pages are checked by hand on a Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { endState } from '../src/machine-local-winget.js';
import { WINGET, type WingetPackage, wingetArgs } from '../src/winget.js';

const BUILD = new URL('../../build/', import.meta.url);
const sources = readdirSync(BUILD).filter((file) => file.endsWith('.nsh')).sort()
  .map((file) => readFileSync(new URL(file, BUILD), 'utf8').replaceAll('\r\n', '\n')).join('\n');
const strings = [...sources.matchAll(/^LangString (\w+) (\d+) "(.*)"$/gm)]
  .map(([, name = '', lang = '', text = '']) => ({ name, lang, text }));
const namesIn = (lang: string): string[] => strings.filter((s) => s.lang === lang).map((s) => s.name).sort();

test('every string of the installer is in English and in Portuguese (#1351)', () => {
  assert.ok(strings.length > 0);
  assert.deepEqual(namesIn('1033'), namesIn('1046'));
  assert.equal(strings.length, namesIn('1033').length * 2, 'no third language, no string defined twice');
  assert.deepEqual(strings.filter((s) => s.text.trim() === ''), []);
});

test('every string the installer shows is defined (#1351)', () => {
  const used = new Set([...sources.matchAll(/\$\((hive\w+)\)/g)].map(([, name = '']) => name));
  assert.deepEqual([...used].sort(), namesIn('1033'));
});

test('only the strings named for WSL speak of it (#1351)', () => {
  const speaking = strings.filter((s) => !s.name.endsWith('Wsl') && /wsl|distro|machine|máquina/i.test(s.text));
  assert.deepEqual(speaking, []);
});

const defined = (name: string): string | undefined => new RegExp(`^!define ${name} "?(.+?)"?$`, 'm').exec(sources)?.[1];

test('the installer offers the Hive\'s own winget packages, Git first (#1351)', () => {
  const offered = [...sources.matchAll(/^ {2}!insertmacro \$\{MACRO\} (\w+) "([^"]+)" "([^"]+)"$/gm)]
    .map(([, key = '', name = '', id = '']): [string, WingetPackage] => [key.toLowerCase(), { id, name }]);
  const { git, claude, codex, copilot } = WINGET;
  assert.deepEqual(offered, Object.entries({ git, claude, codex, copilot }));
});

test('the installer passes winget the Hive\'s flags (#1351)', () => {
  assert.equal(`install --id ${WINGET.git.id} ${defined('HIVE_WINGET_FLAGS')}`, wingetArgs('git').join(' '));
});

test('the installer\'s codes for a tool that was there already are the Hive\'s (#1351)', () => {
  const codes = [...sources.matchAll(/^!define HIVE_ALREADY_\w+ (0x[0-9A-F]{8})$/gm)].map(([, code]) => Number(code));
  assert.deepEqual(codes, [0x8a15002b, 0x8a150061, 0x8a15010d]);
  for (const exitCode of codes) assert.equal(endState(false, { exitCode, lines: [] }, true).state, 'done');
});
