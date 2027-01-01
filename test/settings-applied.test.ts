import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config.js';
import { applyItem, parseItems } from '../src/proposal-items.js';
import { isProblem, problemText } from '../src/reason.js';
import type { Command, Config, SettingsInfo } from '../src/types.js';
import { withApplied } from '../src/ui/lib/settings-applied.js';
import { emptyCommand } from '../src/ui/lib/settings-commands.js';
import { DEFAULT_FORMATTER_DRAFT, emptyLanguageDraft } from '../src/ui/lib/settings-format.js';
import { draftFrom, emptyWorkspace, type SettingsDraft, toSettingsBody } from '../src/ui/lib/settings-form.js';
import { unsavedKeys } from '../src/ui/lib/settings-sections.js';
import { combConfig, workspacesAt } from './fakes.js';

// What an applied proposal wrote, merged into the Settings form that stayed open (#1411)
const LINT: Command = { name: 'lint', menu: true, env: { CI: '1' }, impls: [{ workspace: 'app', command: 'npm run lint', semaphore: 'memory' }] };

function configWith(rest: Record<string, unknown> = {}): Config {
  const [base] = workspacesAt('/repo/app');
  const workspaces = ['app', 'api'].map((name) => ({ ...base, name, path: `/repo/${name}`, env: { MODE: name }, nestedRepos: ['docs'] }));
  return parseConfig(combConfig({ workspaces, stages: [{ name: 'dev', from: {} }], commands: [LINT], commandSemaphores: [{ name: 'memory', limit: 1, reservation: '1m' }], ...rest }));
}
const info = (config?: Config): SettingsInfo => ({ configured: true, home: '/home', language: 'en', tools: [], agents: [], config });
// The config as the server leaves it once the item is applied for app
function applied(config: Config, sent: object): Config {
  const parsed = parseItems([{ reason: { text: 'why', source: 'session' }, ...sent }]);
  if (!Array.isArray(parsed)) return assert.fail(parsed.message);
  const next = applyItem(config, 'app', parsed[0]);
  return isProblem(next) ? assert.fail(problemText(next)) : next;
}
const idsOf = ({ workspaces, commands, commandSemaphores }: SettingsDraft): string[] => [...workspaces, ...commands, ...commandSemaphores].map((row) => row.id);
const ITEMS: object[] = [
  { kind: 'setup', value: 'RUN pnpm install' }, { kind: 'nestedRepo', value: 'site' }, { kind: 'baseBranch', value: 'develop' },
  { kind: 'command', name: 'lint', value: { command: 'pnpm lint' } },
  { kind: 'command', name: 'test', create: { timeout: '10m' }, value: { command: 'pnpm test', semaphore: { name: 'cpu', limit: 2, reservation: '1m' } } },
  { kind: 'semaphore', name: 'memory', value: { limit: 2 } },
  { kind: 'formatter', language: 'typescript', tool: 'biome', value: { args: ['--config-path=x'] } },
  { kind: 'languageServer', language: 'typescript', value: { here: false } },
];

test('with nothing edited, an applied item leaves nothing unsaved, keeps every row id, and the next save sends it (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  for (const sent of ITEMS) {
    const next = applied(config, sent);
    const form = withApplied(saved, saved, info(next));
    assert.deepEqual(unsavedKeys(form.saved, form.draft), [], JSON.stringify(sent));
    assert.deepEqual(idsOf(form.draft).filter((id) => idsOf(saved).includes(id)), idsOf(saved), JSON.stringify(sent));
    assert.deepEqual(toSettingsBody(form.draft), toSettingsBody(draftFrom(info(next))), JSON.stringify(sent));
  }
});

test('rows inside a row keep their ids where nothing of them changed (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  const { draft } = withApplied(saved, saved, info(applied(config, { kind: 'nestedRepo', value: 'site' })));
  assert.equal(draft.workspaces[0].env, saved.workspaces[0].env);
  assert.deepEqual(draft.workspaces[0].nestedRepos.map(({ path }) => path), ['docs', 'site']);
  assert.equal(draft.workspaces[0].nestedRepos[0], saved.workspaces[0].nestedRepos[0]);
  assert.equal(draft.workspaces[1], saved.workspaces[1]);
});

test('an edited field stays and the applied one beside it is taken, in a workspace row (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  const [app, api] = saved.workspaces;
  const edited = { ...saved, workspaces: [{ ...app, name: 'web', baseBranch: 'next' }, api] };
  const both = applied(applied(config, { kind: 'setup', value: 'RUN pnpm install' }), { kind: 'baseBranch', value: 'develop' });
  const form = withApplied(saved, edited, info(both));
  const [row] = form.draft.workspaces;
  assert.deepEqual([row.id, row.name, row.setup, row.baseBranch], [app.id, 'web', 'RUN pnpm install', 'next'], 'the same field edited and applied keeps the edit');
  assert.equal(form.saved.workspaces[0].baseBranch, 'develop');
  assert.deepEqual(unsavedKeys(form.saved, form.draft), ['workspaces']);
});

test('an edited tool takes what was applied beside it, in a language that had no entry too (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  const typescript = { ...emptyLanguageDraft(), formatters: { biome: { ...DEFAULT_FORMATTER_DRAFT, enabled: false } } };
  const edited: SettingsDraft = { ...saved, editor: { ...saved.editor, languages: { typescript } } };
  const both = applied(applied(config, ITEMS[6]), ITEMS[7]);
  const { draft } = withApplied(saved, edited, info(both));
  assert.deepEqual(draft.editor.languages.typescript?.formatters.biome, { enabled: false, args: '--config-path=x', workspaces: 'all' });
  assert.deepEqual(draft.editor.languages.typescript?.server, ['api']);
});

test('an editor edit with nothing applied there stays as it is (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  const go = { ...emptyLanguageDraft(), server: [] };
  const edited: SettingsDraft = { ...saved, editor: { ...saved.editor, languages: { go } } };
  assert.deepEqual(withApplied(saved, edited, info(applied(config, ITEMS[0]))).draft.editor, edited.editor);
});

test('a row added in the form stays, a removed one stays removed, and one gone from the config goes (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  const added = { ...emptyWorkspace(), name: 'site' };
  const edited = { ...saved, workspaces: [saved.workspaces[0], added], commands: [{ ...emptyCommand(), name: 'mine' }] };
  const form = withApplied(saved, edited, info(applied(config, ITEMS[0])));
  assert.deepEqual(form.draft.workspaces.map((w) => w.name), ['app', 'site']);
  assert.equal(form.draft.workspaces[0].setup, 'RUN pnpm install');
  assert.deepEqual(form.draft.commands.map((c) => c.name), ['mine']);
  const without = withApplied(saved, { ...saved, commandSemaphores: [...saved.commandSemaphores].map((s) => ({ ...s, limit: '9' })) }, info(configWith({ commands: [], commandSemaphores: [] })));
  assert.deepEqual([without.draft.commands, without.draft.commandSemaphores], [[], []]);
});

test('a new command points at the rows of its workspace and its semaphore, one renamed in the form too (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  const [app, api] = saved.workspaces;
  const edited = { ...saved, workspaces: [{ ...app, name: 'web' }, api] };
  const { draft } = withApplied(saved, edited, info(applied(config, ITEMS[4])));
  const line = draft.commands.find((c) => c.name === 'test')?.impls[0];
  assert.deepEqual([line?.workspace, line?.semaphore], [app.id, draft.commandSemaphores.find((s) => s.name === 'cpu')?.id]);
});

test('a list inside a row is merged by element: what was applied to one stays beside an edit of another (#1411)', () => {
  const line = (workspace: string, command: string) => ({ workspace, command });
  const config = configWith({ commands: [{ ...LINT, impls: [line('app', 'npm lint'), line('api', 'old api')] }] });
  const saved = draftFrom(info(config));
  const [app, api] = saved.workspaces;
  const [lint] = saved.commands;
  const typescript = { ...emptyLanguageDraft(), server: ['app', 'api'] };
  const scoped = { ...saved, editor: { ...saved.editor, languages: { typescript } } };
  const edited: SettingsDraft = {
    ...scoped, workspaces: [{ ...app, nestedRepos: [...app.nestedRepos, { id: 'mine', path: 'mine' }, { id: 'twice', path: 'lib' }] }, api],
    commands: [{ ...lint, impls: lint.impls.map((impl) => (impl.workspace === api.id ? { ...impl, command: 'new api' } : impl)) }],
    editor: { ...saved.editor, languages: { typescript: { ...typescript, server: ['app', 'api', 'web'] } } },
  };
  const next = [
    { kind: 'command', name: 'lint', value: { command: 'pnpm lint' } }, { kind: 'nestedRepo', value: 'site' }, { kind: 'nestedRepo', value: 'lib' },
  ].reduce(applied, configWith({ commands: [{ ...LINT, impls: [line('app', 'npm lint'), line('api', 'old api')] }], editor: { ...config.editor, languages: { typescript: { server: { workspaces: ['api'] } } } } }));
  const { draft } = withApplied(scoped, edited, info(next));
  assert.deepEqual(draft.commands[0].impls.map((impl) => [impl.workspace, impl.command]), [[app.id, 'pnpm lint'], [api.id, 'new api']]);
  assert.deepEqual(draft.workspaces[0].nestedRepos.map(({ path }) => path), ['docs', 'mine', 'lib', 'site'], 'one both added is there once');
  assert.deepEqual(draft.editor.languages.typescript?.server, ['api', 'web']);
});

test('an answer with no config changes nothing, and no other draft key is touched (#1411)', () => {
  const config = configWith();
  const saved = draftFrom(info(config));
  const same = withApplied(saved, saved, info());
  assert.deepEqual([same.saved === saved, same.draft === saved], [true, true]);
  const { draft } = withApplied(saved, { ...saved, baseBranch: 'mine' }, info({ ...applied(config, ITEMS[0]), baseBranch: 'theirs' }));
  assert.equal(draft.baseBranch, 'mine');
  assert.equal(draft.flows, saved.flows);
});
