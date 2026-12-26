import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AccountEnvDeps } from '../src/account-env.js';
import { createGithubAccount } from '../src/github-account.js';
import type { GhToken } from '../src/github-token.js';
import { createServer, type HiveServer, type ServerDeps } from '../src/server.js';
import type { AgentAvailability, AgentId, PlanLimitsReader, PlanLimitsReport, RateLimits, SettingsBody } from '../src/types.js';
import { APPROVAL_MINUTES_DEFAULT, SIGNALS_DEFAULTS, RATE_LIMIT_WAIT_DEFAULT, DELETE_ACTIVITY_DEFAULTS, SHUTDOWN_IDLE_DEFAULT } from '../src/types.js';
import { bodyFlows, AUTH, GITHUB_ENTRY, STAGES, fakeSourceFactory, fakeSpawn, workspacesAt, tempHive, claudePlan, claudePlanFailure, fakeLog, withToplevel } from './fakes.js';
import { hiveFetch, SECRET } from './secret-client.js';
import { saveClaudeCredential } from '../src/credentials.js';
import { initialState } from '../src/orchestrator.js';
import { saveState } from '../src/state-store.js';
import { fixedDetected } from './fixtures/detected.js';
import { tempDir } from './temp-dir.js';

// POST /plan-limits/refresh: the usage group's ↻ (#223), a reading on demand that replaces the held one instead of merging into it
const BODY: Omit<SettingsBody, 'workspaces'> = {
  prefix: 'HIVE', auth: AUTH, sources: [GITHUB_ENTRY], flows: bodyFlows(STAGES),
  onClose: 'menuBar', deleteActivity: DELETE_ACTIVITY_DEFAULTS, shutdownIdleMinutes: SHUTDOWN_IDLE_DEFAULT, approvalMinutes: APPROVAL_MINUTES_DEFAULT, rateLimitWaitMinutes: RATE_LIMIT_WAIT_DEFAULT, showGithubQuota: false, closeSessionTab: 'keep', closeStageTab: 'keep', closeSessionTabNotice: true, closeStageTabNotice: true, sleepNotice: true, sleepAutoNotice: true, sleepIdleNotice: true, sleepAllNotice: true, closeTerminalTab: 'sleep', closeTerminalTabNotice: true,
  defaultAgent: 'claude', theme: 'system', terminalFont: '', consoleLines: 5000, trustedDomains: [], gitlabHosts: [], shortcuts: {}, fileIcons: { set: 'material', scope: 'all', muted: false }, sidebarsPerView: { left: true, right: true, rightTab: true }, hiveSource: true, createIn: 'hive', notifications: { waiting: true, approval: true, pr: true, failed: true }, checkUpdates: true, signals: SIGNALS_DEFAULTS, editor: { formatOnSave: { enabled: true, workspaces: 'all' }, languages: {} }, commands: [], commandSemaphores: [],
};
const RESET = '2026-09-21T00:00:00.000Z';
const reading = (percent: number, at: string): RateLimits => ({ at, windows: { seven_day: { usedPercent: percent, resetsAt: RESET } } });
const HIGH = reading(95, '2026-09-17T12:00:00.000Z');
const AFTER_UPGRADE = reading(40, '2026-09-17T12:10:00.000Z'); // a bigger plan: same window, lower percent

const postJson = (url: string, body: unknown = {}): Promise<Response> =>
  hiveFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hive-ui': '1' }, body: JSON.stringify(body) });

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'condition not met in time');
}

async function start(t: TestContext, extra: Partial<ServerDeps>, configure = true): Promise<{ base: string; server: HiveServer }> {
  const { home, repo } = await tempHive(t);
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, ...extra, exec: withToplevel(extra.exec ?? (async () => ({ stdout: '' }))) });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  if (configure) assert.equal((await postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...BODY })).status, 200);
  return { base, server };
}

test('POST /plan-limits/refresh replaces the held reading: a lower percent in the same window wins, which the timer\'s merge never lets in', async (t) => {
  let next = HIGH;
  const { base, server } = await start(t, { readPlanLimits: async () => claudePlan(next) });
  await waitFor(() => server.getState()?.rateLimits?.claude?.at === HIGH.at); // the background read after the save
  next = AFTER_UPGRADE;
  await server.refreshPlanLimits();
  assert.equal(server.getState()?.rateLimits?.claude?.windows.seven_day.usedPercent, 95, 'the timer merges: the higher percent stands');
  const res = await postJson(`${base}/plan-limits/refresh`);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.deepEqual(server.getState()?.rateLimits?.claude, AFTER_UPGRADE);
});

test('POST /plan-limits/refresh answers 502 with the reader\'s reason and keeps the held reading', async (t) => {
  let failWith: string | undefined;
  const { base, server } = await start(t, { readPlanLimits: async () => (failWith ? claudePlanFailure(failWith) : claudePlan(HIGH)) });
  await waitFor(() => server.getState()?.rateLimits !== undefined);
  failWith = 'HTTP 429';
  const res = await postJson(`${base}/plan-limits/refresh`);
  assert.deepEqual([res.status, await res.json()], [502, { error: 'HTTP 429' }]);
  assert.deepEqual(server.getState()?.rateLimits?.claude, HIGH);
});

test('POST /plan-limits/refresh answers 502 when the endpoint brings no plan window, and keeps the held reading', async (t) => {
  let next: RateLimits | undefined = HIGH;
  const { base, server } = await start(t, { readPlanLimits: async () => claudePlan(next) });
  await waitFor(() => server.getState()?.rateLimits !== undefined);
  next = undefined;
  const res = await postJson(`${base}/plan-limits/refresh`);
  assert.deepEqual([res.status, await res.json()], [502, { error: 'the usage endpoint answered no plan window' }]);
  assert.deepEqual(server.getState()?.rateLimits?.claude, HIGH);
});

test('POST /plan-limits/refresh is 501 without a reader and 409 before the settings', async (t) => {
  const bare = await start(t, {});
  assert.equal((await postJson(`${bare.base}/plan-limits/refresh`)).status, 501);
  const unset = await start(t, { readPlanLimits: async () => claudePlan(HIGH) }, false);
  assert.equal((await postJson(`${unset.base}/plan-limits/refresh`)).status, 409);
});

test('the refresh dispatches one reading per agent and answers ok while any agent gave one; a failing agent keeps its last reading (#929)', async (t) => {
  const codex: RateLimits = { at: HIGH.at, windows: { thirty_day: { usedPercent: 40, resetsAt: RESET } } };
  let report: PlanLimitsReport = { readings: [{ agent: 'claude', rateLimits: HIGH }, { agent: 'codex', rateLimits: codex }], failures: [] };
  const { base, server } = await start(t, { readPlanLimits: async () => report });
  await waitFor(() => server.getState()?.rateLimits?.codex !== undefined);
  assert.deepEqual(server.getState()?.rateLimits, { claude: HIGH, codex });
  const later: RateLimits = { ...codex, at: AFTER_UPGRADE.at };
  report = { readings: [{ agent: 'codex', rateLimits: later }], failures: [{ agent: 'claude', reason: 'HTTP 429' }] };
  const res = await postJson(`${base}/plan-limits/refresh`);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.deepEqual(server.getState()?.rateLimits, { claude: HIGH, codex: later });
});

test('{ agent } reads that agent only and replaces only its reading; {} reads every agent (#223)', async (t) => {
  const codex: RateLimits = { at: HIGH.at, windows: { thirty_day: { usedPercent: 40, resetsAt: RESET } } };
  const codexLater: RateLimits = { at: AFTER_UPGRADE.at, windows: { thirty_day: { usedPercent: 12, resetsAt: RESET } } };
  let held: Record<AgentId, RateLimits> = { claude: HIGH, codex, copilot: HIGH };
  const asked: (readonly AgentId[] | undefined)[] = [];
  const readPlanLimits = async (agents?: readonly AgentId[]): Promise<PlanLimitsReport> => {
    asked.push(agents);
    return { readings: (agents ?? (['claude', 'codex'] as const)).map((agent) => ({ agent, rateLimits: held[agent] })), failures: [] };
  };
  const { base, server } = await start(t, { readPlanLimits });
  await waitFor(() => server.getState()?.rateLimits?.codex !== undefined); // the background read after the save
  held = { claude: AFTER_UPGRADE, codex: codexLater, copilot: HIGH };
  const one = await postJson(`${base}/plan-limits/refresh`, { agent: 'codex' });
  assert.deepEqual([one.status, await one.json()], [200, { ok: true }]);
  assert.deepEqual(asked.at(-1), ['codex']);
  assert.deepEqual(server.getState()?.rateLimits, { claude: HIGH, codex: codexLater }, 'claude keeps its held reading');
  const all = await postJson(`${base}/plan-limits/refresh`, {});
  assert.deepEqual([all.status, await all.json()], [200, { ok: true }]);
  assert.deepEqual(asked.at(-1), ['claude', 'codex'], 'no list asked: every enabled agent with plan limits (#949)');
  assert.deepEqual(server.getState()?.rateLimits, { claude: AFTER_UPGRADE, codex: codexLater });
});

test('{ agent } that is not an agent with plan limits answers 400 and reads nothing (#223)', async (t) => {
  let reads = 0;
  const { base, server } = await start(t, { readPlanLimits: async () => { reads += 1; return claudePlan(HIGH); } });
  await waitFor(() => server.getState()?.rateLimits?.claude !== undefined);
  const before = reads;
  for (const agent of ['nope', 42, null]) {
    const res = await postJson(`${base}/plan-limits/refresh`, { agent });
    assert.deepEqual([res.status, await res.json()], [400, { error: 'agent has no plan limits' }], String(agent));
  }
  assert.equal(reads, before);
});

test('a one-agent refresh logs only that agent\'s reason: another agent\'s logged failure stays as it was (#223)', async (t) => {
  const { log, lines } = fakeLog();
  const codex: RateLimits = { at: HIGH.at, windows: { thirty_day: { usedPercent: 40, resetsAt: RESET } } };
  const readPlanLimits = async (agents?: readonly AgentId[]): Promise<PlanLimitsReport> => ({
    readings: [{ agent: 'codex', rateLimits: codex }],
    failures: agents === undefined || agents.includes('claude') ? [{ agent: 'claude', reason: 'HTTP 429' }] : [],
  });
  const { server } = await start(t, { readPlanLimits, log });
  const planLines = (): string[] => lines.filter((l) => l.includes('plan limits'));
  await waitFor(() => planLines().length > 0);
  await server.refreshPlanLimits(true, ['codex']);
  assert.deepEqual(planLines(), ['INFO plan limits claude: HTTP 429'], 'never "claude: ok" from a read that did not read claude');
});

test('POST /plan-limits/refresh logs its reason every time it answers 502, a repeat and the no-window fallback included (#557)', async (t) => {
  const { log, lines } = fakeLog();
  let next: PlanLimitsReport = claudePlan(HIGH);
  const { base, server } = await start(t, { readPlanLimits: async () => next, log });
  await waitFor(() => server.getState()?.rateLimits !== undefined);
  next = claudePlanFailure('HTTP 429');
  for (let i = 0; i < 2; i += 1) assert.equal((await postJson(`${base}/plan-limits/refresh`)).status, 502);
  next = claudePlan(undefined);
  assert.equal((await postJson(`${base}/plan-limits/refresh`)).status, 502);
  assert.deepEqual(lines.filter((l) => l.includes('plan limits refresh')), [
    'INFO plan limits refresh: HTTP 429',
    'INFO plan limits refresh: HTTP 429',
    'INFO plan limits refresh: the usage endpoint answered no plan window',
  ]);
});

test('a disabled agent\'s plan limits are never read: not after the save, not on ↻ todos, not on the timer (#949)', async (t) => {
  const asked: AgentId[][] = [];
  const readPlanLimits = async (agents?: readonly AgentId[]): Promise<PlanLimitsReport> => {
    asked.push([...(agents ?? ['claude', 'codex'])]);
    return claudePlan(HIGH);
  };
  const { home, repo } = await tempHive(t);
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, exec: withToplevel(async () => ({ stdout: '' })), readPlanLimits });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const agentEnabled: Record<AgentId, boolean> = { claude: true, codex: false, copilot: false };
  assert.equal((await postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...BODY, agentEnabled })).status, 200);
  await waitFor(() => asked.length > 0);
  assert.equal((await postJson(`${base}/plan-limits/refresh`)).status, 200);
  await server.refreshPlanLimits();
  const one = await postJson(`${base}/plan-limits/refresh`, { agent: 'codex' });
  assert.deepEqual([one.status, await one.json()], [200, { ok: true }], 'a disabled agent\'s ↻ asks no endpoint, so nothing failed');
  assert.deepEqual(asked.filter((list) => list.includes('codex')), [], 'codex is off: no read names it');
});

test('a named Claude account: the save clears Claude\'s windows, neither the timer nor ↻ asks claude nor logs its reason, and only a save that changes accounts dispatches setAccounts (#957)', async (t) => {
  const { log, lines } = fakeLog();
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'accounts-cred-') };
  await saveClaudeCredential('work', { token: 'fake-claude-token-1' }, env); // #952: a selected Claude account must have a credential
  const codex: RateLimits = { at: HIGH.at, windows: { thirty_day: { usedPercent: 40, resetsAt: RESET } } };
  const asked: AgentId[][] = [];
  const readPlanLimits = async (agents?: readonly AgentId[]): Promise<PlanLimitsReport> => {
    const list = [...(agents ?? [])];
    asked.push(list);
    return { readings: list.map((agent) => ({ agent, rateLimits: agent === 'claude' ? HIGH : codex })), failures: [] };
  };
  const { home, repo } = await tempHive(t);
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, exec: withToplevel(async () => ({ stdout: '' })), readPlanLimits, log, credentialsEnv: env });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const save = (extra: Partial<SettingsBody> = {}): Promise<Response> => postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...BODY, ...extra });
  const dispatched = (): string[] => lines.filter((l) => l.startsWith('DEBUG setAccounts'));
  assert.equal((await save()).status, 200);
  await waitFor(() => server.getState()?.rateLimits?.codex !== undefined); // the background read after the first save
  assert.deepEqual(asked.at(-1), ['claude', 'codex'], 'no account selected: claude is read as today');
  assert.deepEqual(dispatched(), ['DEBUG setAccounts none'], 'configure: a state from before #957 has no accounts');
  assert.equal((await save()).status, 200);
  assert.equal(dispatched().length, 1, 'a save that keeps accounts dispatches none');
  assert.equal((await save({ accounts: { claude: 'work' } })).status, 200);
  assert.equal(dispatched().at(-1), 'DEBUG setAccounts claude=work');
  assert.deepEqual(server.getState()?.accounts, { claude: 'work' });
  assert.deepEqual(server.getState()?.rateLimits, { codex }, 'the switch clears Claude\'s windows only');
  const before = asked.length;
  await server.refreshPlanLimits();
  const all = await postJson(`${base}/plan-limits/refresh`);
  const one = await postJson(`${base}/plan-limits/refresh`, { agent: 'claude' });
  assert.deepEqual([all.status, one.status, await one.json()], [200, 200, { ok: true }], 'a Claude-only ↻ asks nothing, so nothing failed');
  assert.deepEqual(asked.slice(before), [['codex'], ['codex']], 'the timer and ↻ todos ask the other agents only; the Claude ↻ asks no endpoint');
  assert.equal(server.getState()?.rateLimits?.claude, undefined);
  assert.deepEqual(lines.filter((l) => l.includes('plan limits claude')), [], 'no Claude reason logged');
});

test('the reader gets the run seam\'s deps: the credential store and gh\'s machine login of the GitHub account (#962)', async (t) => {
  const machine: GhToken = { login: async () => 'octo', token: async () => 'not-a-real-token-962', invalidate: () => {} };
  const seen: AccountEnvDeps[] = [];
  const readPlanLimits: PlanLimitsReader = async (_agents, accounts) => {
    seen.push(accounts);
    return claudePlan(HIGH);
  };
  const { server } = await start(t, { readPlanLimits, githubAccount: createGithubAccount({ machine }) });
  await waitFor(() => seen.length > 0);
  await server.refreshPlanLimits(true);
  assert.ok(seen.every((accounts) => accounts.machineGithub === machine && typeof accounts.credentials === 'function'));
});

const CODEX_READING: RateLimits = { at: HIGH.at, windows: { thirty_day: { usedPercent: 40, resetsAt: RESET } } };

test('the reader gets the machine that has Codex, and none when codex is not asked (#1334)', async (t) => {
  const seen: { agents: AgentId[]; machine: string | undefined }[] = [];
  const readPlanLimits: PlanLimitsReader = async (agents, _accounts, machine) => {
    seen.push({ agents: [...(agents ?? [])], machine: machine?.id });
    return claudePlan(HIGH);
  };
  const { base } = await start(t, { readPlanLimits });
  await waitFor(() => seen.length > 0);
  assert.equal((await postJson(`${base}/plan-limits/refresh`, { agent: 'codex' })).status, 200);
  assert.deepEqual(seen.at(-1), { agents: ['codex'], machine: 'local' });
  assert.equal((await postJson(`${base}/plan-limits/refresh`, { agent: 'claude' })).status, 200);
  assert.deepEqual(seen.at(-1), { agents: ['claude'], machine: undefined }, 'no pick: on Windows it would ask the distros');
  const agentEnabled: Record<AgentId, boolean> = { claude: true, codex: false, copilot: false };
  assert.equal((await postJson(`${base}/settings`, { ...BODY, agentEnabled })).status, 200, 'a save that omits workspaces keeps them');
  assert.equal((await postJson(`${base}/plan-limits/refresh`)).status, 200);
  assert.deepEqual(seen.at(-1), { agents: ['claude'], machine: undefined }, 'a disabled Codex is not picked for');
});

test('with Codex on no machine nobody reads it, no reason is logged, its ↻ answers 200 and a held reading stays (#1334)', async (t) => {
  const { log, lines } = fakeLog();
  let hasCodex = true;
  const agents = (): AgentAvailability[] => [{ agent: 'claude', available: true }, { agent: 'codex', available: hasCodex }];
  const asked: AgentId[][] = [];
  const readPlanLimits: PlanLimitsReader = async (list) => {
    asked.push([...(list ?? [])]);
    return { readings: (list ?? []).map((agent) => ({ agent, rateLimits: agent === 'codex' ? CODEX_READING : HIGH })), failures: [] };
  };
  const { base, server } = await start(t, { readPlanLimits, log, detected: { ...fixedDetected([]), agents } });
  await waitFor(() => server.getState()?.rateLimits?.codex !== undefined);
  hasCodex = false;
  const before = asked.length;
  await server.refreshPlanLimits();
  const all = await postJson(`${base}/plan-limits/refresh`);
  const one = await postJson(`${base}/plan-limits/refresh`, { agent: 'codex' });
  assert.deepEqual([all.status, one.status, await one.json()], [200, 200, { ok: true }]);
  assert.equal(asked.length, before + 2, 'the timer and ↻ todos; Codex\'s own ↻ asks nobody');
  assert.deepEqual(asked.slice(before).filter((list) => list.includes('codex')), []);
  assert.deepEqual(server.getState()?.rateLimits?.codex, CODEX_READING);
  assert.deepEqual(lines.filter((line) => line.includes('plan limits')), []);
});

test('Codex\'s first reading of a boot replaces the held one, maybe another machine\'s login; the next on the same machine merge (#1334)', async (t) => {
  let percent = 40;
  const readPlanLimits: PlanLimitsReader = async (agents) =>
    ({ readings: (agents ?? []).map((agent) => ({ agent, rateLimits: reading(percent, HIGH.at) })), failures: [] });
  const { home, repo } = await tempHive(t);
  await saveState(home, { ...initialState(0), rateLimits: { claude: HIGH, codex: HIGH } });
  const server = createServer({ secret: SECRET, home, sourceFactory: fakeSourceFactory().factory, launchPty: fakeSpawn().spawn, exec: withToplevel(async () => ({ stdout: '' })), readPlanLimits });
  const base = `http://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const held = (agent: AgentId): number | undefined => server.getState()?.rateLimits?.[agent]?.windows.seven_day?.usedPercent;
  assert.equal((await postJson(`${base}/settings`, { workspaces: workspacesAt(repo), ...BODY })).status, 200);
  await waitFor(() => held('codex') === 40);
  assert.equal(held('claude'), 95, 'Claude\'s merges, as before');
  percent = 10;
  await server.refreshPlanLimits();
  assert.equal(held('codex'), 40, 'the same machine: the higher percent of the same window stands');
});
