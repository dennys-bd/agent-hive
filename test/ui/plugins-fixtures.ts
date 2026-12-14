import { vi } from 'vitest';
import type { CatalogueItem, ItemRead, ItemVersion, LaunchOptions, LintInputRead, ReviewerConfig } from '../../src/types';
import type { BasedOn } from '../../src/template';

const EDITED_AT = '2026-10-19T09:00:00.000Z';
/** A catalogue version as GET /api/items answers it (#320: with its editedAt). */
export const versionOf = (name: string, extra: Partial<ItemVersion> = {}): ItemVersion =>
  ({ name, from: 'original', workspaces: [], unknownWorkspaces: [], updateAvailable: false, editedAt: EDITED_AT, ...extra });

/** A catalogue item as GET /api/items answers it, `origin:name` as its id: a skill, the hive original or a workspace's own unless `extra` says. */
export function itemOf(id: string, extra: Partial<CatalogueItem> = {}): CatalogueItem {
  const [origin = '', name = ''] = id.split(':');
  return { id, origin, kind: 'skill', name, description: '', userCreated: false, state: origin === 'hive' ? 'original' : 'workspace', versions: [], onOriginal: [], files: [], usage: [], ...extra };
}

export const BASED_ON: BasedOn = { name: 'superpowers:executing-plans', repo: 'obra/superpowers', ref: 'v4.3.0', license: 'MIT', url: 'https://example.com/superpowers' };
export const SECOND_ORIGIN: BasedOn = { name: 'ecc:planner', repo: 'affaan-m/ECC', ref: 'v2.2.1', license: 'MIT', url: 'https://example.com/ecc' };
export const WORKSPACES = ['agent-hive', 'hive-site'];
export const CATALOGUE: CatalogueItem[] = [
  itemOf('hive:new-spec', { description: 'writes the task spec', usage: [{ kind: 'stage', stage: 'spec' }] }),
  itemOf('hive:new-build', { description: 'builds the plan', state: 'customized', versions: [versionOf('mine'), versionOf('tdd')], basedOn: [BASED_ON], usage: [{ kind: 'stage', stage: 'build' }, { kind: 'caller', id: 'hive:new-spec' }] }),
  itemOf('hive:new-plan', { description: 'slices the spec', state: 'update available', versions: [versionOf('mine')] }),
  itemOf('hive:architect', { kind: 'specialist', description: 'designs' }),
  itemOf('hive-site:deploy', { description: 'publishes the preview' }),
  itemOf('agent-hive:release', { description: 'release notes' }),
];

/** A user-created skill (#983): no original, its one version `mine` on agent-hive, called by new-spec. */
export const OWN = itemOf('hive:release-check', {
  description: 'checks the changelog', userCreated: true, state: 'customized',
  versions: [versionOf('mine', { from: null, workspaces: ['agent-hive'] })], usage: [{ kind: 'caller', id: 'hive:new-spec' }],
});
/** OWN's main file: a header the editor folds, as the other reads' texts have. */
export const OWN_TEXT = '---\nname: release-check\ndescription: checks the changelog\n---\nCheck the changelog.\n';

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** fetch answering GET /api/items with `catalogue()` and `pluginVersion` (#492) and POST /api/items with `post`'s answer; any other path ok. */
export function stubFetch(post: (body: unknown) => Response = (body) => json(itemOf(`hive:${(body as { name: string }).name}`), 201), catalogue: () => CatalogueItem[] = () => CATALOGUE, pluginVersion?: string) {
  const mock = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/api/items' && init?.method === 'POST') return post(JSON.parse(String(init.body)));
    return path === '/api/items' ? json({ items: catalogue(), ...(pluginVersion === undefined ? {} : { pluginVersion }) }) : json({ ok: true });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** new-build's template in the editor's tests (#319). Lines: header 1–6, `# new-build` 7, the introduction 9, `## Input` 11, a chain 14–18
 * (if 14, else 16, endif 18), `## Stops` 20. */
export const BUILD_TEXT = [
  '---',
  'name: new-build',
  'description: builds the plan',
  'variables:',
  '  delivery: { values: [stacked, single], default: single, workspaces: { hive-site: stacked } }',
  '---',
  '# new-build',
  '',
  'Intro, then /hive:new-pr.',
  '',
  '## Input',
  '',
  'Read the plan for {{ workspace }}.',
  '{% if delivery == "stacked" %}',
  'One PR per slice.',
  '{% else %}',
  'A single PR.',
  '{% endif %}',
  '',
  '## Stops',
  '',
  'Stop at the end.',
  '',
].join('\n');
/** new-spec's original: a plain SKILL.md with a header and no Liquid. */
export const SPEC_TEXT = '---\nname: new-spec\ndescription: writes the task spec\n---\n# new-spec\n\n## Input\n\nThe issue.\n';

/** A read as GET /api/items/:id answers it: the catalogue's item, the version, each file (with savedAt when given). */
export function readOf(id: string, version: string | null, files: Record<string, string>, savedAt?: string): ItemRead {
  const item = CATALOGUE.find((i) => i.id === id) ?? itemOf(id);
  return { item, version, files: Object.entries(files).map(([path, text]) => ({ path, text, ...(savedAt === undefined ? {} : { savedAt }) })) };
}

export interface SaveBody { version: string | null; path: string; text: string; from?: string }
export interface NewVersionBody { name: string; from: string }
export interface DismissedBody { version: string | null; keys: string[] }
export interface ReviewBody { version: string | null; path: string; text: string }
export interface SettingsPost { prefix?: string; reviewer: ReviewerConfig }
export interface AssignBody { workspace: string; version: string | null }
export interface AssistBody { version: string | null; path: string; text: string; request: string; selection?: { startLine: number; endLine: number }; agent?: string; model?: string }
/** The editor's server (#319, #320): `reads` keyed `id@version` ('' for the original); a test may swap `catalogue` from its hooks. #327: the lint
 * input (empty when absent) and the dismissals, keyed as `reads`, which a PUT writes unless `putDismissed` answers it. */
export interface ItemsServer {
  catalogue: CatalogueItem[];
  reads: Record<string, ItemRead>;
  save?(id: string, body: SaveBody): Response | Promise<Response>; // a promise holds the save in flight (#331)
  revert?(id: string, version: string): Response;
  createVersion?(id: string, body: NewVersionBody): Response; // POST …/versions
  rename?(id: string, version: string, body: { name: string }): Response; // PATCH …/versions/:version
  assign?(id: string, body: AssignBody): Response; // POST …/assign
  assist?(id: string, body: AssistBody, signal?: AbortSignal | null): Response | Promise<Response>; // POST …/assist (#331), with the request's signal
  lintInput?: LintInputRead;
  dismissed?: Record<string, string[]>;
  putDismissed?(id: string, body: DismissedBody): Response;
  review?(id: string, body: ReviewBody, init: RequestInit): Response | Promise<Response>; // #329: POST …/review
  reviewer?: ReviewerConfig; // #329: the saved `reviewer` key, which an ok POST /settings writes; set, the harness provides the setting
  postSettings?(body: SettingsPost): Response;
  launchOptions?: LaunchOptions;
  putGlobal?(name: string, body: { value: unknown } | undefined): Response; // #1173: PUT (a body) or DELETE (none) /variables/:name
  putVariable?(workspace: string, name: string, body: { value: unknown } | undefined): Response; // #621: PUT (a body) or DELETE (none) …/variables/:name
}

function answerDismissed(server: ItemsServer, id: string, url: URL, init?: RequestInit): Response {
  if (init?.method !== 'PUT') return json(server.dismissed?.[`${id}@${url.searchParams.get('version') ?? ''}`] ?? []);
  const body = JSON.parse(String(init.body)) as DismissedBody;
  if (server.putDismissed) return server.putDismissed(id, body);
  server.dismissed = { ...server.dismissed, [`${id}@${body.version ?? ''}`]: body.keys };
  return json(body.keys);
}

// POST /settings (#329): the test's answer, else ok; an ok answer writes the reviewer key, as the server's save would
function answerSettings(server: ItemsServer, init?: RequestInit): Response {
  const body = JSON.parse(String(init?.body)) as SettingsPost;
  const answer = server.postSettings?.(body) ?? json({ ok: true });
  if (answer.ok) server.reviewer = body.reviewer;
  return answer;
}

/** The catalogue once a write made `name` (#320): the item lists it, customized, as GET /api/items answers after the store wrote it. */
export const withVersion = (catalogue: CatalogueItem[], id: string, name: string): CatalogueItem[] =>
  catalogue.map((i) => (i.id !== id || i.versions.some((v) => v.name === name) ? i : { ...i, state: 'customized', versions: [...i.versions, versionOf(name)] }));

const notServed = (what: string): Response => json({ error: `no ${what}` }, 500);

// One write of the editor: the body parsed, the test's answer, a 500 when the test gave none
function writeOf(server: ItemsServer, id: string, sub: string | undefined, version: string, init: RequestInit): Response | Promise<Response> {
  const body: unknown = JSON.parse(String(init.body ?? 'null'));
  if (init.method === 'PUT') return server.save?.(id, body as SaveBody) ?? notServed('save');
  if (init.method === 'DELETE') return server.revert?.(id, version) ?? notServed('revert');
  if (init.method === 'PATCH') return server.rename?.(id, version, body as { name: string }) ?? notServed('rename');
  if (sub === 'assist') return server.assist?.(id, body as AssistBody, init.signal) ?? notServed('assist');
  if (sub === 'assign') return server.assign?.(id, body as AssignBody) ?? notServed('assign');
  return server.createVersion?.(id, body as NewVersionBody) ?? notServed('create');
}

/** fetch for the editor: GET /api/items, GET /api/items/:id[?version=], the writes of #319 and #320, GET /api/lint-input and GET / PUT …/dismissed (#327) and POST …/review (#329). */
export function stubItems(server: ItemsServer) {
  const mock = vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(path, 'http://hive');
    if (url.pathname === '/api/lint-input') return json(server.lintInput ?? { catalogue: [], scripts: [], variables: {}, globals: {}, builtIns: {} });
    if (url.pathname === '/settings') return answerSettings(server, init);
    if (url.pathname === '/launch-options') return json(server.launchOptions ?? {});
    const variable = /^\/workspaces\/([^/]+)\/variables\/([^/]+)$/.exec(url.pathname); // #621
    if (variable !== null) {
      const body = init?.method === 'DELETE' ? undefined : (JSON.parse(String(init?.body)) as { value: unknown });
      return server.putVariable?.(decodeURIComponent(variable[1] ?? ''), decodeURIComponent(variable[2] ?? ''), body) ?? notServed('variable');
    }
    const global = /^\/variables\/([^/]+)$/.exec(url.pathname); // #1173
    if (global !== null) {
      const body = init?.method === 'DELETE' ? undefined : (JSON.parse(String(init?.body)) as { value: unknown });
      return server.putGlobal?.(decodeURIComponent(global[1] ?? ''), body) ?? notServed('global');
    }
    const [, , , rawId, sub, version] = url.pathname.split('/'); // '', 'api', 'items', id, 'files' | 'versions' | 'assign' | 'dismissed', version
    if (rawId === undefined) return json({ items: server.catalogue });
    const id = decodeURIComponent(rawId);
    if (sub === 'dismissed') return answerDismissed(server, id, url, init);
    if (sub === 'review') return server.review?.(id, JSON.parse(String(init?.body)) as ReviewBody, init ?? {}) ?? notServed('review');
    if (init?.method !== undefined && init.method !== 'GET') return writeOf(server, id, sub, decodeURIComponent(version ?? ''), init);
    const read = server.reads[`${id}@${url.searchParams.get('version') ?? ''}`];
    return read === undefined ? json({ error: `no item ${id}` }, 404) : json(read);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** The variables pane's template (#321). Lines: delivery 4 (from hive), e2eCommand 5 (required, no value for agent-hive, an entry of a
 * workspace no longer configured), reviewDepth 6 (unused), testCommand 7 (from hive, default null), the description 8 (a main file is saved only with name and description), the fence 9; the body uses e2eCommand
 * and testCommand on line 11, delivery on 12. */
export const VARS_TEXT = [
  '---',
  'name: new-build',
  'variables:',
  '  delivery: { values: [stacked, single], default: single, workspaces: { hive-site: stacked } }',
  '  e2eCommand: { required: true, workspaces: { hive-site: pnpm e2e, old-site: x } }',
  '  reviewDepth: { default: full }',
  '  testCommand: { default: null }',
  'description: builds a slice',
  '---',
  '',
  'Run {{ e2eCommand }}, then {{ testCommand }}.',
  '{% if delivery == "stacked" %}',
  'One PR per slice.',
  '{% endif %}',
  '',
].join('\n');
/** new-build's original for the pane: it declares delivery and testCommand, so the others are "yours". */
export const VARS_ORIGINAL = '---\nname: new-build\nvariables:\n  delivery: { values: [stacked, single], default: single }\n  testCommand: { default: null }\n---\n{{ testCommand }} {{ delivery }}\n';
