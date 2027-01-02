import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ShownItem } from '../src/types.js';
import { setLanguage } from '../src/ui/i18n.js';
import { hidesText, itemTitle, itemView } from '../src/ui/lib/proposal-item.js';

// What the review page says of an item (#1411), for each of the 12 kinds
beforeEach(() => setLanguage('en'));

const shown = (sent: object): ShownItem =>
  ({ id: 'i1', reason: { text: 'why', source: 'session' }, applied: false, isOutOfDate: false, affects: [], ...sent }) as unknown as ShownItem;
const linesOf = (sent: object): string[] => itemView(shown(sent)).lines.map(({ mark, text }) => `${mark}${text}`);
const titleOf = (sent: object): [string, string] => { const { name, place } = itemTitle(shown(sent)); return [name, place]; };

test('a setting with no value today shows only the added line, and one that replaces a value shows both (#1411)', () => {
  assert.deepEqual(linesOf({ kind: 'setupTimeout', value: '10m' }), ['+10m']);
  assert.deepEqual(linesOf({ kind: 'setupTimeout', value: '10m', today: '5m' }), ['−5m', '+10m']);
  assert.deepEqual(linesOf({ kind: 'baseBranch', value: 'develop', today: 'main' }), ['−main', '+develop']);
  assert.deepEqual(linesOf({ kind: 'nestedRepo', value: 'site' }), ['+site']);
});

test('a multi-line script shows each line whole, and an empty one today is no line (#1411)', () => {
  const value = 'COPY .env\nRUN pnpm install --frozen-lockfile';
  assert.deepEqual(linesOf({ kind: 'setup', value, today: 'RUN pnpm install --frozen-lockfile' }), ['+COPY .env', ' RUN pnpm install --frozen-lockfile']);
  assert.deepEqual(linesOf({ kind: 'teardown', value, today: '' }), ['+COPY .env', '+RUN pnpm install --frozen-lockfile']);
});

test('a variable shows its value in the interface\'s words (#1411)', () => {
  assert.deepEqual(linesOf({ kind: 'variable', name: 'flags', value: null, today: true }), ['−yes', '+no value']);
  assert.deepEqual(linesOf({ kind: 'variable', name: 'tries', value: 3, today: '' }), ['−empty', '+3']);
  assert.deepEqual(linesOf({ kind: 'variable', name: 'text', value: 'one\ntwo' }), ['+one', '+two']);
});

test('a command shows its semaphore, and a new one what sits outside its line (#1411)', () => {
  const value = { command: 'pnpm test', semaphore: 'memory' };
  assert.deepEqual(linesOf({ kind: 'command', name: 'test', value, today: { command: 'npm test' } }), ['−npm test', '+pnpm test', '+semaphore: memory']);
  const create = { menu: false, timeout: '10m' };
  const whole = { command: 'pnpm test', semaphore: { name: 'memory', limit: 2, reservation: '1m' } };
  assert.deepEqual(linesOf({ kind: 'command', name: 'test', create, value: whole }),
    ['+pnpm test', '+semaphore: memory · 2 at the same time · turn reservation 1m', '+timeout: 10m', '+not in the task menu']);
  assert.deepEqual(linesOf({ kind: 'command', name: 'test', create: { menu: true }, value: { command: 'pnpm test' } }), ['+pnpm test']);
});

test('one named key shows bare, several show labelled (#1411)', () => {
  assert.deepEqual(linesOf({ kind: 'semaphore', name: 'memory', value: { limit: 2 }, today: { limit: 1 } }), ['−1', '+2']);
  assert.deepEqual(linesOf({ kind: 'semaphore', name: 'memory', value: { limit: 2, reservation: '2m' }, today: { limit: 1, reservation: '2m' } }),
    ['−at the same time: 1', '+at the same time: 2', ' turn reservation: 2m']);
  const biome = { kind: 'formatter', language: 'typescript', tool: 'biome' };
  assert.deepEqual(linesOf({ ...biome, value: { args: ['--config-path', 'x'] }, today: { args: [] } }), ['+--config-path x']);
  assert.deepEqual(linesOf({ ...biome, value: { enabled: false }, today: { enabled: true } }), ['−on', '+off']);
  assert.deepEqual(linesOf({ ...biome, kind: 'checker', value: { enabled: true, args: ['-x'], here: false } }), ['+on', '+arguments: -x', '+in this workspace: off']);
  assert.deepEqual(linesOf({ kind: 'languageServer', language: 'go', value: { here: true }, today: { here: false } }), ['−in this workspace: off', '+in this workspace: on']);
});

test('each kind has its name and its place in Settings (#1411)', () => {
  assert.deepEqual(titleOf({ kind: 'setup', value: 'x' }), ['worktree setup', 'workspaces · runs in each new worktree']);
  assert.deepEqual(titleOf({ kind: 'teardown', value: 'x' }), ['worktree teardown', 'workspaces · runs before the Hive removes the worktree']);
  assert.deepEqual(titleOf({ kind: 'setupTimeout', value: '5m' }), ['timeout per step', 'workspaces · worktree setup']);
  assert.deepEqual(titleOf({ kind: 'teardownTimeout', value: '5m' }), ['timeout per step', 'workspaces · worktree teardown']);
  assert.deepEqual(titleOf({ kind: 'baseBranch', value: 'main' }), ['base branch', 'execution · base branch per workspace']);
  assert.deepEqual(titleOf({ kind: 'nestedRepo', value: 'docs' }), ['nested repo', 'workspaces · each task gets a worktree of it']);
  assert.deepEqual(titleOf({ kind: 'variable', name: 'testCommand', value: 'x' }), ['testCommand', 'variables']);
  assert.equal(itemTitle(shown({ kind: 'variable', name: 'testCommand', value: 'x' })).isMono, true);
  assert.deepEqual(titleOf({ kind: 'command', name: 'lint', value: { command: 'x' } }), ['lint', 'commands · only when you or a stage runs it']);
  assert.deepEqual(titleOf({ kind: 'semaphore', name: 'memory', value: { reservation: '1m' } }), ['memory', 'Command Semaphores · turn reservation']);
  assert.deepEqual(titleOf({ kind: 'semaphore', name: 'memory', value: { limit: 1, reservation: '1m' } }), ['memory', 'Command Semaphores · at the same time · turn reservation']);
  assert.deepEqual(titleOf({ kind: 'formatter', language: 'python', tool: 'ruff', value: { enabled: true } }), ['ruff', 'editor · Python formatter']);
  assert.deepEqual(titleOf({ kind: 'checker', language: 'python', tool: 'ruff', value: { args: ['-x'] } }), ['ruff', 'editor · Python checker arguments']);
  assert.deepEqual(titleOf({ kind: 'languageServer', language: 'go', value: { here: true } }), ['language server', 'editor · Go']);
});

test('a language the Hive does not know shows as it was sent (#1411)', () => {
  assert.deepEqual(titleOf({ kind: 'formatter', language: 'cobol', tool: 'cobfmt', value: { enabled: true } }), ['cobfmt', 'editor · cobol formatter']);
});

test('a value already set reads as such, and an applied item keeps its new value with no mark (#1411)', () => {
  const same = itemView(shown({ kind: 'setup', value: 'a\nb', today: 'a\nb' }));
  assert.deepEqual([same.isAlreadySet, same.lines.map((line) => line.mark)], [true, [' ', ' ']]);
  assert.equal(itemView(shown({ kind: 'setup', value: 'a', today: 'b' })).isAlreadySet, false);
  const applied = itemView(shown({ kind: 'setup', value: 'a', today: 'b', applied: true }));
  assert.deepEqual([applied.isAlreadySet, applied.lines], [false, [{ mark: ' ', text: 'a' }]]);
});

test('an out-of-date item says both values when each is one line (#1411)', () => {
  const textOf = (sent: object): string | undefined => itemView(shown({ isOutOfDate: true, ...sent })).outOfDate;
  assert.equal(textOf({ kind: 'setupTimeout', value: '10m', today: '5m' }), 'changed after the proposal: it was no limit, now it is 5m');
  assert.equal(textOf({ kind: 'baseBranch', value: 'develop', was: 'main' }), 'changed after the proposal: it was main, now it is no value');
  assert.equal(textOf({ kind: 'setup', value: 'x', was: 'a\nb', today: 'a' }), 'changed after the proposal');
  assert.equal(textOf({ kind: 'setup', value: 'x', was: 'a', today: 'b', isOutOfDate: false }), undefined);
});

test('another workspace is named with what of it the item reaches, in both languages (#1411)', () => {
  const textsOf = (sent: object): string[] => itemView(shown(sent)).affects.map(({ text }) => text);
  const commands = [{ workspace: 'api', reach: { kind: 'commands', names: ['test', 'lint'] } }];
  const memory = { kind: 'semaphore', name: 'memory', affects: commands };
  const scope = [{ workspace: 'api', reach: { kind: 'scope' } }];
  const biome = { kind: 'formatter', language: 'typescript', tool: 'biome', affects: scope };
  const sentences = (): string[] => [
    ...textsOf({ ...memory, value: { limit: 2 } }), ...textsOf({ ...memory, value: { reservation: '1m' } }), ...textsOf({ ...memory, value: { limit: 2, reservation: '1m' } }),
    ...textsOf({ ...biome, value: { args: ['-x'] } }), ...textsOf({ ...biome, value: { enabled: true } }), ...textsOf({ ...biome, value: { enabled: false, args: ['-x'] } }),
    ...textsOf({ ...biome, value: { enabled: true, args: ['-x'] } }),
  ];
  assert.deepEqual(sentences(), [
    'also changes api: the new limit applies to test and lint', 'also changes api: the new turn reservation applies to test and lint',
    'also changes api: the new limit and turn reservation apply to test and lint', 'also changes api: the new arguments apply there',
    'also changes api: biome is turned on there', 'also changes api: biome is turned off there', 'also changes api: biome is turned on there, with the new arguments',
  ]);
  setLanguage('pt');
  assert.deepEqual(sentences(), [
    'muda também api: o limite novo vale para test e lint', 'muda também api: a reserva da vez nova vale para test e lint',
    'muda também api: o limite e a reserva da vez novos valem para test e lint', 'muda também api: os argumentos novos valem lá',
    'muda também api: biome fica ligado lá', 'muda também api: biome fica desligado lá', 'muda também api: biome fica ligado lá, com os argumentos novos',
  ]);
});

test('what does not show is written out wherever the item has it, and the item says it hides text (#1411)', () => {
  const hidden = shown({ kind: 'variable', name: 'test\u200BCommand', value: 'pnpm test\u{E0041}', was: 'a\u202E', today: 'b\u2066', isOutOfDate: true });
  const view = itemView(hidden);
  assert.deepEqual(view.lines.map(({ text }) => text), ['b⟨U+2066⟩', 'pnpm test⟨U+E0041⟩']);
  assert.equal(view.name, 'test⟨U+200B⟩Command');
  assert.equal(view.outOfDate, 'changed after the proposal: it was a⟨U+202E⟩, now it is b⟨U+2066⟩');
  assert.equal(itemView(shown({ kind: 'formatter', language: 'co\u202Ebol', tool: 'x', value: { enabled: true } })).place, 'editor · co⟨U+202E⟩bol formatter');
  assert.deepEqual([view.hidesText, hidesText(hidden)], [true, true]);
  assert.equal(hidesText(shown({ kind: 'command', name: 'lint', value: { command: 'x', semaphore: 'mem\u200Bory' } })), true);
  assert.equal(hidesText(shown({ kind: 'setup', value: 'RUN a\n\tb', today: 'a\u200B' })), false, 'only what it would write counts');
});

test('a value that only reads like today\'s is never already set, and shows both (#1411)', () => {
  const of = (today: unknown, value: unknown): [boolean, string[]] => {
    const sent = { kind: 'variable', name: 'text', value, today };
    return [itemView(shown(sent)).isAlreadySet, linesOf(sent)];
  };
  assert.deepEqual(of(null, 'no value'), [false, ['−no value', '+"no value"']]);
  assert.deepEqual(of('', 'empty'), [false, ['−empty', '+"empty"']]);
  assert.deepEqual(of('a\nb', 'a\r\nb'), [false, ['−a', '+a⟨U+000D⟩', ' b']]);
  const args = { kind: 'formatter', language: 'typescript', tool: 'biome', value: { args: ['a b'] }, today: { args: ['a', 'b'] } };
  assert.deepEqual([itemView(shown(args)).isAlreadySet, linesOf(args)], [false, ['−a b', '+a b']]);
  const turned = { kind: 'semaphore', name: 'memory', value: { limit: 1, reservation: '1m' }, today: { reservation: '1m', limit: 1 } };
  assert.equal(itemView(shown(turned)).isAlreadySet, true, 'the order of the keys is no difference');
});

test('a script too long to compare line by line shows today\'s lines and then the new ones (#1411)', () => {
  const long = (word: string): string => Array.from({ length: 2000 }, (_, index) => `${word} ${index}`).join('\n');
  const { lines } = itemView(shown({ kind: 'setup', value: `same\n${long('new')}`, today: `same\n${long('old')}` }));
  assert.deepEqual([lines.length, lines[0], lines[2001]], [4002, { mark: '−', text: 'same' }, { mark: '+', text: 'same' }]);
});
