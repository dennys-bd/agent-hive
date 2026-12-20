import type { State } from './types.js';

/** What a masked name stands for (#736, decision 5): its alias is `<kind-n>`, or `<user>` and `<machine>` for this machine's own. host: a
 * self-hosted GitLab host or a Jira site. */
export type NameKind = 'workspace' | 'repo' | 'task' | 'account' | 'host' | 'user' | 'machine';
/** One identifying string. Values of the same kind and key share an alias: a task's title, slug and branch are one `<task-n>`. */
export interface ReportName { kind: NameKind; key: string; value: string }
/** What the server knows beyond the config's comb and the state: the workspaces' repositories, the connected accounts, the service hosts
 * (gitlabHosts, the Jira sites) and this machine's user and host names. */
export interface KnownNames { repositories: readonly string[]; accounts: readonly string[]; hosts: readonly string[]; user: string; machines: readonly string[] }
/** The part of a Config the names come from; a Config satisfies it, and a test needs no full one. */
export interface NamedComb { comb: { workspaces: readonly { name: string }[]; sources: readonly { name: string }[] } }
export type NamedState = Pick<State, 'tasks' | 'activities' | 'activityRecords'>;

export const MIN_NAME_LENGTH = 3; // decision 5: a shorter value would mask unrelated text
const UNNUMBERED: ReadonlySet<NameKind> = new Set(['user', 'machine']);
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;

// The owner of `owner/name`, or of a GitLab path's top group
const ownerOf = (repository: string): string => repository.split('/')[0] ?? repository;

// A task's title, and the slugs and branch of its activities: a record keeps its slug past the activity's deletion, and old log lines carry it
function taskNames(state: NamedState): ReportName[] {
  const titles = state.tasks.map((task) => ({ key: task.item.itemId, value: task.item.title }));
  const work = state.activityRecords.flatMap((record) => {
    const key = record.taskIds[0];
    if (key === undefined) return []; // a workspace's local activity names no task
    const activity = state.activities.find((a) => a.id === record.id);
    return [record.slug, activity?.slug, activity?.branch].flatMap((value) => (value === undefined ? [] : [{ key, value }]));
  });
  return [...titles, ...work].map(({ key, value }): ReportName => ({ kind: 'task', key, value }));
}

/** Every identifying string of the live Hive (#736, decision 5). Accounts come first, so a repository owner that is also a login shares its alias. */
export function reportNames(config: NamedComb, state: NamedState, known: KnownNames): ReportName[] {
  const named = (kind: NameKind) => (value: string): ReportName => ({ kind, key: value, value });
  const machine = (kind: 'user' | 'machine') => (value: string): ReportName => ({ kind, key: '', value });
  return [
    ...known.accounts.map(named('account')),
    ...known.repositories.flatMap((repository) => [named('repo')(repository), named('account')(ownerOf(repository))]),
    ...known.hosts.map(named('host')),
    ...config.comb.workspaces.map((w) => named('workspace')(w.name)),
    ...config.comb.sources.map((s) => named('workspace')(s.name)),
    ...taskNames(state),
    machine('user')(known.user),
    ...known.machines.map(machine('machine')),
  ];
}

// GitHub, GitLab, Atlassian, then Anthropic and OpenAI, whose short `sk-` also ends words such as task-: it needs a start, which a colour code or a
// URL escape is too. Last, what follows an Authorization scheme, with a digit so that prose is left
const TOKEN = new RegExp([
  /(?:gh[opusr]_|github_pat_|gl(?:pat|oas|soat|rt|rtr|dt|cbt|ptt|ft|imt|agent|ffct)-|AT[ACS]TT)[\w.=-]{16,}/,
  /(?:(?<![A-Za-z\d])|(?<=\[[\d;]*m|%[\dA-F]{2}))sk-[\w.=-]{16,}/,
  /pk_\d+_\w{16,}/, // ClickUp's (#1242), sent with no scheme: the user id's digits tell it from a pk_ name
  /(?<=\b(?:[Bb]earer|[Bb]asic) )(?=\S*\d)[\w.+/=~-]{16,}/,
].map(({ source }) => source).join('|'), 'g');

/** Every API token in `text` as `<token>` (#761). hive.log never holds one on purpose; a command's own output might. */
export const maskTokens = (text: string): string => text.replace(TOKEN, '<token>');

// Aliases numbered per kind in the order the report first shows them; the maps live for one maskNames call
function aliasMaker(): (name: ReportName) => string {
  const aliases = new Map<string, string>();
  const counts = new Map<NameKind, number>();
  return ({ kind, key }) => {
    const id = `${kind}\u0000${key}`;
    const known = aliases.get(id);
    if (known !== undefined) return known;
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    const alias = UNNUMBERED.has(kind) ? `<${kind}>` : `<${kind}-${n}>`;
    aliases.set(id, alias);
    return alias;
  };
}

/** Every name in `lines` replaced by its alias (#736, decision 5), with one alias table for all of them: the toast's error text and the log
 * share it (decision 4). One regex pass, so an alias is never masked again; at one place the longest name wins, so `owner/name` goes whole
 * before its owner. The first name given for a value keeps it. Case-sensitive and not bounded to words (decision 5): a name inside a longer
 * word is masked too, which is the safe side for a report. */
export function maskNames(lines: readonly string[], names: readonly ReportName[]): string[] {
  const byValue = new Map<string, ReportName>();
  for (const name of names) {
    if (name.value.length >= MIN_NAME_LENGTH && !byValue.has(name.value)) byValue.set(name.value, name);
  }
  if (byValue.size === 0) return [...lines];
  const values = [...byValue.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(values.map((v) => v.replace(REGEXP_SPECIAL, '\\$&')).join('|'), 'g');
  const aliasOf = aliasMaker();
  return lines.map((line) => line.replace(pattern, (value) => {
    const name = byValue.get(value);
    return name === undefined ? value : aliasOf(name);
  }));
}
