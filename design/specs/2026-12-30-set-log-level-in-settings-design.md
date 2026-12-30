# Set the log level in Settings — design

Task: OWJVKK6C-1 (created in the Hive; no issue number).
Extends: the log threshold and its `warn` level (#742, `src/log.ts`, `src/facts.ts`), the Settings sections (#510,
`src/ui/lib/settings-sections.ts`) and the Settings search (#689, `src/ui/lib/settings-search.ts`). Their specs are not in this
repository; this one describes only the delta against the code as it is.

## Problem

`logLevel` is a valid key of `hive.config.json`, and every save of Settings already applies it to the running loggers (`activate` in
`src/server.ts`). But the form has no field for it, and `configFrom` always keeps the file's value. The only way to get debug logs is to
find the key in the code and edit the file by hand.

## Approach

Settings › app gets a **log** card with one radio row per level. Each row shows the level's name and what it writes to `hive.log`. The
value travels like every other field: draft, `POST /settings`, `configFrom`, `parseConfig`, the file, then `activate`. No route, reducer
event, dependency or runtime mechanism is added.

## Closed decisions

Nobody was available to answer questions in this run; every row marked `assumed` was settled from the task and the code.

| Decision | Choice | Reason | Source |
|---|---|---|---|
| Values | `warn`, `info`, `debug`, in that order, unchanged | They are the parser's (`LOG_LEVELS`) | task |
| How it is saved | With the form's save bar, through `POST /settings` | "saved like any other field" | task |
| When it applies | On save, through the existing `activate` | It already calls `setLevel` on both loggers | task |
| Copy | One line per level, in English and Portuguese | The task states what each line says | task |
| Classification | Architectural, so it has a spec file | More than two files, and `SettingsBody` changes | assumed |
| Section | app | It is "how the Hive looks and behaves on this computer" and has the save bar. maintenance holds no draft field and its actions run at once, by its own rule | assumed |
| Card | A new full-width card, `log`, after the tours card and before the telemetry card | No existing app card is about logging; six half-width cards precede it, so the grid keeps no hole | assumed |
| Control | A radio group with the three lines always visible | The explanation is the point of the field; a select hides it until opened | assumed |
| Option labels | The literal `warn`, `info`, `debug` in both languages, monospaced, not translated | They match the file and the lines' tags in `hive.log` | assumed |
| Body without the key | Keeps the saved value; a first save without it gets `info` | The rule of the other keys; partial saves (trusted domains, memory cap) omit it | assumed |
| Form's default | `info` with no saved config | The parser's default, `DEFAULT_CONFIG.logLevel` | assumed |
| Hand edit while Settings is open | The next save of the form overwrites it | The same as every other field the form always sends | assumed |
| Where the list lives | `LogLevel` and `LOG_LEVELS` move from `src/log.ts` to `src/types.ts`, with no re-export | `src/log.ts` imports `node:fs`, so the browser bundle cannot read a value from it; `THEMES` and `ON_CLOSE` already live in `types.ts` | assumed |
| `facts.jsonl` | Still follows the same level; the card names only `hive.log` | Existing behaviour (#742), and the task asks for copy about `hive.log` | assumed |

## Configuration

No new key. `logLevel` in `hive.config.json` keeps its validation (`parseConfig`), its default (`info`) and its error message:
`hive.config.json: "logLevel" must be one of: warn, info, debug`. `POST /settings` now accepts `logLevel` in its body; a bad value is
answered with a 400 carrying that message, and nothing is written.

## Types

- `src/types.ts`: `export const LOG_LEVELS = ['warn', 'info', 'debug'] as const;` and
  `export type LogLevel = (typeof LOG_LEVELS)[number];`, in the shape of `ON_CLOSE`. The type import from `./log.js` goes away.
- `SettingsBody` gains `logLevel?: LogLevel`: the form always sends it; an API caller that omits it keeps the saved one; a first save
  without it writes `info`.
- `SettingsDraft` (`src/ui/lib/settings-form.ts`) gains `logLevel: LogLevel`.
- `Config.logLevel` is unchanged.

## Behaviour per file

- `src/log.ts`, `src/facts.ts`, `src/config.ts`: import `LogLevel` or `LOG_LEVELS` from `./types.js`. `RecordLevel` stays in `src/log.ts`.
- `src/settings-save.ts`: `configFrom` reads `body.logLevel ?? current?.logLevel`. The comment "never in the body: the file is the switch"
  is replaced by the rule above.
- `src/server.ts`: no behaviour change. The comment beside `log.setLevel` in `activate` says the level comes from the saved config, on
  every save, without a restart.
- `src/ui/lib/settings-form.ts`: `draftFrom` reads `config?.logLevel ?? 'info'`; `toSettingsBody` always sends `draft.logLevel`. No
  validation: the control offers only valid values.
- `src/ui/lib/settings-sections.ts`: `SECTION_OF.logLevel` is `'app'`, which gives the unsaved mark and the save bar.
- `src/ui/components/settings/LogGroup.tsx` (new): `LogGroup({ value, onChange })`, a `SettingsGroup` titled `settings.group.log`, with
  `isWide`. Inside, a wrapper with `id={settingAnchor('settings.logLevel')}` holds the visible label `settings.logLevel` and a
  `RadioGroup` labelled by it (`aria-labelledby`), with one row per `LOG_LEVELS` entry: a `RadioGroupItem` with its label, the level's
  name, and its line, tied by `aria-describedby`. The row follows `Choice` in `src/ui/components/flow-template/DoneOptions.tsx`. The
  module exports its own `searchEntries()`: the card, and the field under it with `settings.logLevel.debug` as its `keys`, so searching for
  a word of that line, such as "debug", finds the field.
- `src/ui/components/settings/AppSection.tsx`: renders `LogGroup` between `ToursGroup` and `TelemetryGroup`, always (it does not depend on
  `tours`), passing `draft.logLevel` and `onChange({ logLevel })`; `searchEntries` includes the card's entries in the same position.
- `src/ui/i18n.ts`, both languages:

| Key | English | Portuguese |
|---|---|---|
| `settings.group.log` | `log` | `log` |
| `settings.logLevel` | `log level` | `nível do log` |
| `settings.logLevel.warn` | `writes only refusals and failures to hive.log` | `grava no hive.log só recusas e falhas` |
| `settings.logLevel.info` | `also writes what the Hive did` | `grava também o que o Hive fez` |
| `settings.logLevel.debug` | `also writes what the Hive received (debug), never a response or a token` | `grava também o que o Hive recebeu (debug), nunca uma resposta nem um token` |

The rows run from least to most, so each "also" adds to the row above it.

## Design references

None as files: the design system is not in this repository. The pattern to match in code is `SettingsGroup` and the `Choice` rows of
`src/ui/components/flow-template/DoneOptions.tsx`. No new colour is used.

## Tests

- `test/settings-save.test.ts`: `configFrom` takes `logLevel` from the body over the saved file; a body without it keeps the saved
  value; with neither it is `info`; a value outside the list rejects with the parser's message.
- `test/server.test.ts`: `POST /settings` with `logLevel: 'debug'` switches the logger (`LEVEL debug`) without a restart and writes the
  file; a bad value answers 400 and leaves the file and the level as they were. The existing test for a body without the key stays.
- `test/settings-form.test.ts`: `draftFrom` reads a saved `debug` and defaults to `info`; `toSettingsBody` always sends the level. The two
  whole-object comparisons (the empty draft and the body) gain the key.
- `test/log.test.ts`: imports `LOG_LEVELS` from `src/types.ts`; its assertions do not change.
- `test/ui/LogGroup.test.tsx` (new): the three radios show in order, each with its description, the saved one is checked, and choosing
  `debug` calls `onChange('debug')`.
- `test/ui/AppSection.test.tsx`: the card renders with and without `tours`, a choice patches `{ logLevel }`, and the search entry's anchor
  exists in the page; "debug" finds the field.
- `test/ui/Settings.test.tsx`: choosing `debug` and saving posts `logLevel: 'debug'`.

A test must not use the `config …` info line as proof of a switch to `warn`: that line is written after the switch, so `warn` drops it.

## Done

- In Settings › app, the log card shows `warn`, `info` and `debug`, each with what it writes, in English and in Portuguese.
- Choosing `debug` and saving makes `DEBUG` lines appear in the running Hive's `hive.log`, without a restart, and
  `hive.config.json` holds `"logLevel": "debug"`. Changing the signal writes one at once (`DEBUG setSignal …`).
- Choosing `info` again and saving stops the `DEBUG` lines, also without a restart.
- Reopening Settings shows the saved level.
- Searching Settings for "log level", "nível do log" (in Portuguese) or "debug" leads to the field.
- `pnpm test:affected` is green.

## Out of scope

- What each level writes, the log's format, rotation or location, and a viewer for it.
- A level of its own for `facts.jsonl`. At `warn` it keeps dropping its `info` records, so the numbers of the memory card, which are read
  from it, go blank as the runs in its window age out. This happens today with a hand-edited file.
- Keeping a hand edit made while the form is open.
- Documenting the key in the README: Settings is now where it is found.
