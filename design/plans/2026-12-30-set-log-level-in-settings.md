# Set the log level in Settings Implementation Plan

> **For agentic workers:** implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking; every task ends with `pnpm test:affected` green and a commit.

**Goal:** `warn`, `info` or `debug` can be chosen in Settings › app and applies to the running Hive on save.

**Architecture:** The server already applies `config.logLevel` to both loggers on every save (`activate` in `src/server.ts`); only the way in is missing. Task 1 lets `POST /settings` carry the key and moves the level list to `src/types.ts`, which the browser bundle can import. Task 2 adds the key to the form's draft and a "log" card with one radio row per level.

**Tech Stack:** TypeScript strict, Express, React, Radix radio group (`src/ui/components/ui/radio-group.tsx`), `node:test`, vitest with Testing Library.

**Spec:** `design/specs/2026-12-30-set-log-level-in-settings-design.md`. It extends the log threshold (#742), the Settings sections (#510) and the Settings search (#689), whose specs are not in this repository.

## Global Constraints

- Test command: `pnpm test:affected`. It must be green before every commit.
- Node 24, pnpm, TypeScript strict, no `any`. ESM: every relative import under `src/` and `test/` (outside `src/ui` components and `test/ui`) ends in `.js`.
- No new runtime dependency, route or reducer event.
- The values are `warn`, `info`, `debug`, in that order; the default is `info`.
- The error message does not change: `hive.config.json: "logLevel" must be one of: warn, info, debug`.
- The level names are shown literally in both languages, monospaced. The other copy is the spec's, verbatim, in English and Portuguese.
- No new colour. Files under 400 lines, functions under 50 lines (`src/server.ts`, `src/types.ts`, `src/config.ts` and `src/ui/i18n.ts` are already longer; do not split them here).
- Code comments in English, saying why, not what.
- Never create or edit anything under `docs/`.
- Conventional commits (`<type>: <description>`), no `Co-Authored-By`, no `Claude-Session` trailer.

## File map

| File | Change |
|---|---|
| `src/types.ts` | modified — `LOG_LEVELS` and `LogLevel` live here; `SettingsBody.logLevel` (Task 1) |
| `src/log.ts` | modified — the two declarations leave; imports the type (Task 1) |
| `src/facts.ts` | modified — imports `LogLevel` from `./types.js` (Task 1) |
| `src/config.ts` | modified — imports `LOG_LEVELS` from `./types.js` (Task 1) |
| `src/settings-save.ts` | modified — the body's level wins over the saved one (Task 1) |
| `src/server.ts` | modified — one comment (Task 1) |
| `test/log.test.ts` | modified — import only (Task 1) |
| `test/settings-save.test.ts` | modified — one test (Task 1) |
| `test/server.test.ts` | modified — one test (Task 1) |
| `src/ui/lib/settings-form.ts` | modified — `SettingsDraft.logLevel`, read and sent (Task 2) |
| `src/ui/lib/settings-sections.ts` | modified — the field belongs to `app` (Task 2) |
| `src/ui/i18n.ts` | modified — five keys, both languages (Task 2) |
| `src/ui/components/settings/LogGroup.tsx` | new — the card and its search entries (Task 2) |
| `src/ui/components/settings/AppSection.tsx` | modified — renders the card, lists its entries (Task 2) |
| `test/settings-form.test.ts` | modified — one test, two whole-object comparisons (Task 2) |
| `test/ui/LogGroup.test.tsx` | new — the card (Task 2) |
| `test/ui/AppSection.test.tsx` | modified — two tests (Task 2) |
| `test/ui/Settings.test.tsx` | modified — one test (Task 2) |
| `test/ui/Settings.search.test.tsx` | modified — two more queries (Task 2) |

## Index

| Task | Files | Lines | Risk |
|---|---|---|---|
| [Task 1: Accept the log level in a settings save](#task-1-accept-the-log-level-in-a-settings-save) | `src/types.ts`, `src/log.ts`, `src/facts.ts`, `src/config.ts`, `src/settings-save.ts`, `src/server.ts`, `test/log.test.ts`, `test/settings-save.test.ts`, `test/server.test.ts` | ~20 | Low |
| [Task 2: Add the log card to Settings](#task-2-add-the-log-card-to-settings) | `src/ui/lib/settings-form.ts`, `src/ui/lib/settings-sections.ts`, `src/ui/i18n.ts`, `src/ui/components/settings/LogGroup.tsx`, `src/ui/components/settings/AppSection.tsx`, `test/settings-form.test.ts`, `test/ui/LogGroup.test.tsx`, `test/ui/AppSection.test.tsx`, `test/ui/Settings.test.tsx`, `test/ui/Settings.search.test.tsx` | ~65 | Low |

## Tasks

### Task 1: Accept the log level in a settings save

<details>
<summary>Task 1: Accept the log level in a settings save</summary>

**Files:**
- Modify: `src/types.ts:2` (import), `src/types.ts:36` (after `OnClose`), `SettingsBody` (after `checkUpdates?: boolean;`)
- Modify: `src/log.ts:9-13`
- Modify: `src/facts.ts:4-5`
- Modify: `src/config.ts:3-5`
- Modify: `src/settings-save.ts:68`
- Modify: `src/server.ts:1193`
- Test: `test/log.test.ts:6,10`, `test/settings-save.test.ts`, `test/server.test.ts`

**Interfaces:**
- Consumes: nothing from another task.
- Produces, all in `src/types.ts`:
  - `export const LOG_LEVELS = ['warn', 'info', 'debug'] as const`
  - `export type LogLevel = 'warn' | 'info' | 'debug'` (derived from `LOG_LEVELS`)
  - `SettingsBody.logLevel?: LogLevel`; a `POST /settings` body that carries it is written and applied

- [ ] **Step 1: Write the failing tests**

In `test/log.test.ts`, take `LOG_LEVELS` from its new place. Replace the two import lines:

```ts
import { createAppender, createLogger, describeChanges, describeEffect, describeEvent, generations, LOG_FILE, LOG_GENERATIONS, MESSAGE_MAX, passes, shortId } from '../src/log.js';
```

```ts
import { LOG_LEVELS, SIGNALS_DEFAULTS, type Activity, type Checkpoint, type HookPayload, type Task, type Stage, type Worker, type State, type Item } from '../src/types.js';
```

In `test/settings-save.test.ts`, after the test `configFrom writes the flows the body sends, …(#565)` (`savedHome`, `TWO`, `combConfig`, `CONFIG_FILE` and `tempDir` are already in the file):

```ts
test('configFrom takes the log level the body sends over the saved one; a body without it keeps the saved one, info when the file has none', async (t) => {
  const bare = await savedHome(t, TWO); // combConfig writes no logLevel
  assert.equal((await configFrom(bare, { prefix: 'HIVE' })).logLevel, 'info');
  assert.equal((await configFrom(bare, { prefix: 'HIVE', logLevel: 'debug' })).logLevel, 'debug');
  const home = await tempDir(t, 'home-');
  await writeFile(join(home, CONFIG_FILE), JSON.stringify({ ...combConfig({ flows: TWO }), logLevel: 'debug' }));
  assert.equal((await configFrom(home, { prefix: 'HIVE' })).logLevel, 'debug', 'an API caller that omits it');
  assert.equal((await configFrom(home, { prefix: 'HIVE', logLevel: 'warn' })).logLevel, 'warn');
  const bad = JSON.parse('{ "prefix": "HIVE", "logLevel": "trace" }') as Parameters<typeof configFrom>[1]; // what an API caller can send
  await assert.rejects(configFrom(home, bad), { message: 'hive.config.json: "logLevel" must be one of: warn, info, debug' });
});
```

In `test/server.test.ts`, right after the test `POST /settings re-reads logLevel from hive.config.json …`, whose assertions stay as they are (its `formBody` becomes `partialBody`, with a comment saying that the form itself always sends the level):

```ts
test('POST /settings with a logLevel writes it and switches the logger without a restart; a bad one is a 400 that changes nothing', async (t) => {
  const { log, lines } = fakeLog();
  const { base, home, port } = await start(t, BODY, log);
  const file = join(home, 'hive.config.json');
  const savedLevel = async (): Promise<string> => (JSON.parse(await readFile(file, 'utf8')) as { logLevel: string }).logLevel;
  assert.equal((await postJson(`${base}/settings`, { ...BODY, logLevel: 'debug' })).status, 200);
  assert.equal(await savedLevel(), 'debug');
  assert.equal(lines.filter((l) => l.startsWith('LEVEL')).at(-1), 'LEVEL debug');
  assert.ok(lines.includes(`INFO config port=${port} sources=board:github logLevel=debug stages=fila`));

  const switches = lines.filter((l) => l.startsWith('LEVEL')).length;
  const refused = await postJson(`${base}/settings`, { ...BODY, logLevel: 'trace' });
  assert.equal(refused.status, 400);
  assert.deepEqual(await refused.json(), { error: 'hive.config.json: "logLevel" must be one of: warn, info, debug' });
  assert.equal(await savedLevel(), 'debug', 'the file is as it was');
  assert.equal(lines.filter((l) => l.startsWith('LEVEL')).length, switches, 'the logger is as it was');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm test:affected`
Expected: FAIL in `tsc`: `'"../src/types.js"' has no exported member named 'LOG_LEVELS'` in `test/log.test.ts`, and `'logLevel' does not exist in type 'Partial<SettingsBody>'` in `test/settings-save.test.ts`.

- [ ] **Step 3: Move the list and accept the key**

`src/types.ts`: delete line 2, `import type { LogLevel } from './log.js';`. After `export type OnClose = (typeof ON_CLOSE)[number];` add:

```ts

/** The threshold logLevel sets on hive.log and facts.jsonl (#742), from least to most written. Here, not in log.ts, whose node:fs the
 * browser bundle cannot load: the parser and Settings' log card both read it. */
export const LOG_LEVELS = ['warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
```

In `SettingsBody`, after `checkUpdates?: boolean;`:

```ts
  /** The form always sends it; an API caller that omits it keeps the saved one. A first save without it writes info, the parser's default. */
  logLevel?: LogLevel;
```

`src/log.ts`: the import from `./types.js` and the lines under it become (the `LogLevel` and `LOG_LEVELS` declarations are gone):

```ts
import type { BenchmarkEvent, Stage, Effect, HiveEvent, LogLevel, Worker, State } from './types.js';

export type RecordLevel = 'error' | LogLevel; // what a line or a record carries: error passes every threshold
export const LOG_FILE = 'hive.log';
```

`src/facts.ts`, lines 4 and 5:

```ts
import { createAppender, generations, type Logger, type LoggerOptions, passes, type RecordLevel, shortId, UNSAFE_CHARS } from './log.js';
import type { AgentId, LogLevel, MemoryKind, MemoryRefusalCode, Signal } from './types.js';
```

`src/config.ts`: delete `import { LOG_LEVELS } from './log.js';` and extend line 3:

```ts
import { LOCAL_MACHINE, LOG_LEVELS, WORKSPACE_HEX_COLOR, WORKSPACE_PRESET_COLORS } from './types.js';
```

`src/settings-save.ts`, line 68:

```ts
    logLevel: body.logLevel ?? current?.logLevel, // the form always sends it; an API caller that omits it keeps the saved one
```

`src/server.ts`, in `activate`, only the comment changes:

```ts
    log.setLevel(config.logLevel); // the config being saved, on every save: Settings or a hand edit switches the level without a restart
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm test:affected`
Expected: PASS, the existing `logLevel` tests of `test/config.test.ts`, `test/server.test.ts` and `test/hive.test.ts` included.

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/log.ts src/facts.ts src/config.ts src/settings-save.ts src/server.ts test/log.test.ts test/settings-save.test.ts test/server.test.ts
git commit -m "feat: accept the log level in a settings save"
```

</details>

### Task 2: Add the log card to Settings

<details>
<summary>Task 2: Add the log card to Settings</summary>

**Files:**
- Create: `src/ui/components/settings/LogGroup.tsx`
- Modify: `src/ui/lib/settings-form.ts:10` (import), `:83` (`SettingsDraft`), `:162` (`draftFrom`), `:381` (`toSettingsBody`)
- Modify: `src/ui/lib/settings-sections.ts:31`
- Modify: `src/ui/i18n.ts:1362,1463` (en), `:5790,5891` (pt)
- Modify: `src/ui/components/settings/AppSection.tsx:1-4,179-180,192-194`
- Test: `test/ui/LogGroup.test.tsx` (new), `test/settings-form.test.ts`, `test/ui/AppSection.test.tsx`, `test/ui/Settings.test.tsx`, `test/ui/Settings.search.test.tsx`

**Interfaces:**
- Consumes from `src/types.ts` (Task 1): `LOG_LEVELS` (`readonly ['warn', 'info', 'debug']`), `LogLevel`, `SettingsBody.logLevel?: LogLevel`. The server writes and applies the key.
- Produces: `SettingsDraft.logLevel: LogLevel`; `LogGroup({ value, onChange }: { value: LogLevel; onChange(level: LogLevel): void })` and `searchEntries(): SettingEntry[]` in `LogGroup.tsx`. No later task uses them.

- [ ] **Step 1: Write the failing tests**

`test/ui/LogGroup.test.tsx` (new):

```tsx
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { LogGroup } from '@/components/settings/LogGroup';
import { setLanguage, t } from '@/i18n';

beforeEach(() => setLanguage('en'));

const COPY = {
  en: [
    'writes only refusals and failures to hive.log',
    'also writes what the Hive did',
    'also writes what the Hive received (debug), never a response or a token',
  ],
  pt: [
    'grava no hive.log só recusas e falhas',
    'grava também o que o Hive fez',
    'grava também o que o Hive recebeu (debug), nunca uma resposta nem um token',
  ],
} as const;

test.each(['en', 'pt'] as const)('the log card shows the three levels in order, each saying what it writes (%s)', (language) => {
  setLanguage(language);
  render(<LogGroup value="info" onChange={vi.fn()} />);
  const card = screen.getByRole('region', { name: t('settings.group.log') });
  const group = within(card).getByRole('radiogroup', { name: t('settings.logLevel') });
  const radios = within(group).getAllByRole('radio');
  expect(radios.map((r) => r.getAttribute('value'))).toEqual(['warn', 'info', 'debug']);
  expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
  (['warn', 'info', 'debug'] as const).forEach((level, i) => {
    expect(within(group).getByRole('radio', { name: level })).toHaveAccessibleDescription(COPY[language][i]);
  });
});

test('choosing a level hands it over', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<LogGroup value="info" onChange={onChange} />);
  await user.click(screen.getByRole('radio', { name: 'debug' }));
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenLastCalledWith('debug');
});
```

`test/ui/AppSection.test.tsx`: the import of `settings-search` becomes

```tsx
import { searchSettings, settingAnchor } from '@/lib/settings-search';
```

and at the end of the file:

```tsx
test('the log card is there with and without the tours card, after it, and a choice patches the draft\'s level', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const draft = draftFrom(undefined);
  const { rerender } = render(<AppSection draft={draft} onChange={onChange} />);
  expect(screen.getByRole('radio', { name: 'info' })).toHaveAttribute('aria-checked', 'true');
  await user.click(screen.getByRole('radio', { name: 'debug' }));
  expect(onChange).toHaveBeenLastCalledWith({ logLevel: 'debug' });

  const tours = { devTools: { info: undefined, known: undefined, refresh: async () => undefined }, onReplay: vi.fn() };
  rerender(<AppSection draft={{ ...draft, logLevel: 'warn' }} onChange={onChange} tours={tours} />);
  expect(screen.getByRole('radio', { name: 'warn' })).toHaveAttribute('aria-checked', 'true');
  const cards = screen.getAllByRole('region').map((card) => card.id);
  expect(cards.slice(-2)).toEqual([settingAnchor('settings.tours'), settingAnchor('settings.group.log')]);
});

test('the Settings search lands on the log level by its name and by "debug"', () => {
  render(<AppSection draft={draftFrom(undefined)} onChange={vi.fn()} />);
  for (const query of ['nível do log', 'log level', 'debug']) {
    const [hit] = searchSettings(query, searchEntries(), 'pt');
    expect(hit?.entry.anchor, query).toBe(settingAnchor('settings.logLevel'));
  }
  expect(document.getElementById(settingAnchor('settings.logLevel'))).toContainElement(screen.getByRole('radio', { name: 'debug' }));
});
```

`test/ui/Settings.test.tsx`, after the test `the general tab: the close select offers menu bar and quit, …(#513)`:

```tsx
test('the log level chosen in app goes out with the save', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn(async () => undefined);
  render(<Settings info={info} onSaved={onSaved} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/settings/source-columns?type=github&owner=acme&number=1&auth=cli'));
  await open(user, 'app');
  await user.click(screen.getByRole('radio', { name: 'debug' }));
  await user.click(screen.getByRole('button', { name: t('settings.save') }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  const [, init] = fetchMock.mock.calls.find(([url]) => url === '/settings')!;
  expect(JSON.parse(String(init?.body)).logLevel).toBe('debug');
});
```

`test/ui/Settings.search.test.tsx`, in `what the nav search found before is still found, now as settings (#510, #689)`: append two queries to the end of the list, so it ends with

```tsx
'agente padrão', 'comandos', 'nível do log', 'debug']) {
```

`test/settings-form.test.ts`:

In the test `draftFrom fills every field as strings from a github config, and defaults an empty setup`, in the object `empty` is compared with, change `consoleLines: String(CONSOLE_LINES_DEFAULT), shortcuts: {},` to

```ts
consoleLines: String(CONSOLE_LINES_DEFAULT), logLevel: 'info', shortcuts: {},
```

In the test `toSettingsBody emits only filled keys, …`, in the object `body` is compared with, after `consoleLines: 20000,` add

```ts
    logLevel: 'info',
```

After the test `the draft carries checkUpdates and toSettingsBody always sends it (#1165)` add:

```ts
test('the draft carries logLevel and toSettingsBody always sends it', () => {
  assert.equal(draftFrom(undefined).logLevel, 'info', 'a new form: the parser\'s default');
  const saved = draftFrom(info({ ...CONFIG, logLevel: 'debug' }));
  assert.equal(saved.logLevel, 'debug');
  assert.equal(toSettingsBody(saved).logLevel, 'debug', 'an untouched form saves the level it loaded');
  assert.equal(toSettingsBody({ ...saved, logLevel: 'warn' }).logLevel, 'warn');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm test:affected`
Expected: FAIL: `Property 'logLevel' does not exist on type 'SettingsDraft'` from `tsc`, and `test/ui/LogGroup.test.tsx` cannot resolve `@/components/settings/LogGroup`.

- [ ] **Step 3: Carry the level in the draft**

`src/ui/lib/settings-form.ts`: add `type LogLevel` to the import from `'../../types.js'`, after `type Language`. Then, in `SettingsDraft`, after the `consoleLines` line:

```ts
  logLevel: LogLevel; // the log card's choice, edited on app
```

in `draftFrom`, after the `consoleLines` line:

```ts
    logLevel: config?.logLevel ?? 'info', // the parser's default (DEFAULT_CONFIG), which lives beside node imports the bundle cannot load
```

in `toSettingsBody`, after the `consoleLines` line:

```ts
    logLevel: draft.logLevel, // always sent
```

`src/ui/lib/settings-sections.ts`, the `app` line of `SECTION_OF`:

```ts
  language: 'app', theme: 'app', fileIcons: 'app', sidebarsPerView: 'app', terminalFont: 'app', trustedDomains: 'app', consoleLines: 'app', logLevel: 'app', onClose: 'app', notifications: 'app', checkUpdates: 'app',
```

- [ ] **Step 4: Add the copy**

`src/ui/i18n.ts`, English, after `'settings.consoleLines.hint'`:

```ts
  'settings.logLevel': 'log level',
  'settings.logLevel.warn': 'writes only refusals and failures to hive.log',
  'settings.logLevel.info': 'also writes what the Hive did',
  'settings.logLevel.debug': 'also writes what the Hive received (debug), never a response or a token', // (debug): the search's word for the field
```

English, after `'settings.group.terminal': 'terminal',`:

```ts
  'settings.group.log': 'log',
```

Portuguese (`const pt`), after its `'settings.consoleLines.hint'`:

```ts
  'settings.logLevel': 'nível do log',
  'settings.logLevel.warn': 'grava no hive.log só recusas e falhas',
  'settings.logLevel.info': 'grava também o que o Hive fez',
  'settings.logLevel.debug': 'grava também o que o Hive recebeu (debug), nunca uma resposta nem um token',
```

Portuguese, after its `'settings.group.terminal': 'terminal',`:

```ts
  'settings.group.log': 'log',
```

- [ ] **Step 5: Create the card**

`src/ui/components/settings/LogGroup.tsx`:

```tsx
import { useId } from 'react';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { type MessageKey, t } from '@/i18n';
import { type SettingEntry, settingAnchor, settingEntry } from '@/lib/settings-search';
import { LOG_LEVELS, type LogLevel } from '../../../types';

interface LogGroupProps { value: LogLevel; onChange(level: LogLevel): void }

const WRITES: Record<LogLevel, MessageKey> = { warn: 'settings.logLevel.warn', info: 'settings.logLevel.info', debug: 'settings.logLevel.debug' };

// The level is shown as hive.log and hive.config.json write it, in every language
function LevelRow({ level }: { level: LogLevel }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-[13px] leading-[18px]">
      <RadioGroupItem id={id} value={level} aria-describedby={`${id}-text`} className="mt-0.5" />
      <div className="flex flex-col">
        <label htmlFor={id} className="font-mono">{level}</label>
        <span id={`${id}-text`} className="text-muted-foreground text-xs">{t(WRITES[level])}</span>
      </div>
    </div>
  );
}

/** Settings › app, "log": what hive.log records, applied by the save with no restart. Radio rows, not a select: what each level writes has to be
 * read before choosing it. */
export function LogGroup({ value, onChange }: LogGroupProps) {
  const id = useId();
  return (
    <SettingsGroup title="settings.group.log" isWide>
      <div id={settingAnchor('settings.logLevel')} className="flex flex-col gap-3">
        <span id={id} className="font-medium text-sm leading-none">{t('settings.logLevel')}</span>
        <RadioGroup aria-labelledby={id} value={value} onValueChange={(level) => onChange(level as LogLevel)}>
          {LOG_LEVELS.map((level) => <LevelRow key={level} level={level} />)}
        </RadioGroup>
      </div>
    </SettingsGroup>
  );
}

/** The card's entries of the Settings search (#689); debug's line is the synonym, since "debug" is what someone looks for. */
export const searchEntries = (): SettingEntry[] => [
  settingEntry('settings.group.log', 'app'),
  settingEntry('settings.logLevel', 'app', 'settings.group.log', 'settings.logLevel.debug'),
];
```

- [ ] **Step 6: Show it in app**

`src/ui/components/settings/AppSection.tsx`: after the `field-row` import add

```tsx
import { LogGroup, searchEntries as logEntries } from '@/components/settings/LogGroup';
```

In `AppSection`, between the tours and the telemetry lines:

```tsx
      {tours && <ToursGroup {...tours} />}
      <LogGroup value={draft.logLevel} onChange={(logLevel) => onChange({ logLevel })} />
      {tours?.telemetry && <TelemetryGroup telemetry={tours.telemetry} />}
```

In `searchEntries`, between the tours and the telemetry entries:

```tsx
    ...(tours === undefined ? [] : tourEntries(tours)),
    ...logEntries(),
    ...(tours?.telemetry === undefined ? [] : telemetryEntries(tours.telemetry)),
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `pnpm test:affected`
Expected: PASS, including the existing `every entry lands on an element once its view is open` of `test/ui/Settings.search.test.tsx`, which now covers the two new anchors.

- [ ] **Step 8: Commit**

```bash
git add src/ui/lib/settings-form.ts src/ui/lib/settings-sections.ts src/ui/i18n.ts src/ui/components/settings/LogGroup.tsx src/ui/components/settings/AppSection.tsx test/settings-form.test.ts test/ui/LogGroup.test.tsx test/ui/AppSection.test.tsx test/ui/Settings.test.tsx test/ui/Settings.search.test.tsx
git commit -m "feat: set the log level in Settings"
```

</details>

## Self-review notes

Checked by reading; no code, test or build was run.

- **Spec coverage:** configuration, body key, type move, `configFrom` and the server comment are Task 1; draft, section, copy, card, search and page order are Task 2. Every test line of the spec has a test here. Reopening Settings on the saved level is covered by the `draftFrom` test.
- **Placeholders:** none found.
- **Type consistency:** `LOG_LEVELS`, `LogLevel` and `SettingsBody.logLevel` are used in Task 2 as Task 1 defines them.
- **Index and header:** two tasks, both anchors match their headings. There is no `**Issue:**` line because the task has no issue.
- **Confirming steps:** none; no step depends on a fact that only running code settles.

Answered as `assumed`, with nobody available to ask:

- Two tasks, split at the API: Task 1 ends green and useful on its own (an API caller can set the level). The draft key and the card share Task 2, since a draft key with no control delivers nothing.
- The new tests carry no issue number in their names, because the task has none.
- The card's place before the telemetry card is asserted by its place after the tours card; rendering telemetry in that test would need its routes faked for no extra coverage of this change.
