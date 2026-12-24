import { stripVTControlCharacters } from 'node:util';
import { awaitingOf, canPushOf, checkOf, decisionOf, headRollup, isObject, mergeState, nodesOf, readable, rollupFields, SUITE_FIELDS } from './pr-checks.js';
import { type Alias, aliasedQuery, aliasOf } from './pull-requests.js';
import type { CiCheck, CiChecks, CiPrRead, PrReviewsRead, Stage, StageCiCheck } from './types.js';

// A PR's CI for a wait checking ci (#834), on top of #758's checks (pr-checks.ts): the same rollup and the same states, plus what the stage
// needs (the head commit, the Actions run behind each check run, the base branch's required checks) and the verdict. Pure.

/** Per PR: its mergeability, merge state and base branch name (#264, #669), its base branch's required checks and signatures rule (#669), the
 * login's permission on its repository (#854), the default branch's workflows folder (#11), its last commits' signatures (#669) and #758's rollup,
 * with the head's oid, its check suites (#854) and each check run's workflow run and suite creation (#598); then its reviews (#1184): GitHub's
 * decision and the latest opinion of each reviewer who can write, so a stranger on a public repository neither approves nor asks. */
// ponytail: the last 100 commits only (#669): a PR with more is judged on its last 100; page `signatures` when one shows up
export const CI_FIELDS = 'mergeable baseRefName mergeStateStatus baseRef { refUpdateRule { requiredStatusCheckContexts requiresSignatures } '
  + 'rules(first: 100) { nodes { type parameters { ... on RequiredStatusChecksParameters { requiredStatusChecks { context } } } } } } '
  + 'repository { viewerPermission workflows: object(expression: "HEAD:.github/workflows") { ... on Tree { entries { name } } } } '
  + 'signatures: commits(last: 100) { nodes { commit { oid signature { isValid } } } } '
  + rollupFields(`oid ${SUITE_FIELDS} `, ' checkSuite { createdAt workflowRun { databaseId } }')
  + ' reviewDecision latestOpinionatedReviews(first: 100, writersOnly: true) { nodes { id state } }';

// GitHub's text reaches the output and the card: ANSI and every control character but the tab and the line break go, and a check's name
// keeps no line break either, so it cannot forge a header line
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
export const cleanText = (text: string): string => stripVTControlCharacters(text).replace(CONTROL, '');
export const cleanName = (name: string): string => cleanText(name.replace(/[\r\n]/g, ' '));

/** One aliased query for every link; none for no link. */
export const ciQuery = (urls: string[]): string | undefined => aliasedQuery(urls, CI_FIELDS);

// The Actions run behind a check run; none for a status context or a check run from outside Actions
function runIdOf(node: unknown): { runId?: number } {
  const suite = isObject(node) && isObject(node.checkSuite) ? node.checkSuite : undefined;
  const run = suite !== undefined && isObject(suite.workflowRun) ? suite.workflowRun : undefined;
  return typeof run?.databaseId === 'number' ? { runId: run.databaseId } : {};
}

// The head commit's sha: what a re-run is counted against
function headOf(alias: Alias): string | undefined {
  const [node] = nodesOf(alias.headCommit);
  const oid = isObject(node) && isObject(node.commit) ? node.commit.oid : undefined;
  return typeof oid === 'string' ? oid : undefined;
}

// The base branch's protection rule as the login sees it; null for an admin on a ruleset-only branch (seen on this repository's main, #669)
const ruleOf = (alias: Alias): Record<string, unknown> | undefined =>
  (isObject(alias.baseRef) && isObject(alias.baseRef.refUpdateRule) ? alias.baseRef.refUpdateRule : undefined);

// #1317: the check names the base's rulesets require: refUpdateRule is null for an admin on a ruleset-only branch, as for signatures (#669)
function rulesetChecks(alias: Alias): string[] {
  const rules = isObject(alias.baseRef) ? nodesOf(alias.baseRef.rules) : [];
  return rules.flatMap((rule) => {
    const parameters: Record<string, unknown> = isObject(rule) && rule.type === 'REQUIRED_STATUS_CHECKS' && isObject(rule.parameters) ? rule.parameters : {};
    const checks: unknown[] = Array.isArray(parameters.requiredStatusChecks) ? parameters.requiredStatusChecks : [];
    return checks.flatMap((check) => (isObject(check) && typeof check.context === 'string' ? [check.context] : []));
  });
}

// The base branch's required check names, branch protection and rulesets alike, each once; absent when neither shows any
function requiredOf(alias: Alias): { required?: string[] } {
  const names = ruleOf(alias)?.requiredStatusCheckContexts;
  const ruled = rulesetChecks(alias);
  if (!Array.isArray(names)) return ruled.length > 0 ? { required: [...new Set(ruled)] } : {};
  return { required: [...new Set([...names.filter((n): n is string => typeof n === 'string'), ...ruled])] };
}

// #11: a repository with no workflow file on its default branch runs no Actions, so a PR there with no checks holds nothing. Only a read answer
// marks it: no repository or no workflows field keeps the wait, and so does a base branch requiring checks, which an outside CI reports late.
// Known ceiling: a PR adding the repository's first workflow is not waited on.
function noCiOf(repository: unknown, required: readonly string[] = []): { noCi?: true } {
  if (required.length > 0 || !isObject(repository) || !('workflows' in repository)) return {};
  const { workflows } = repository;
  if (workflows === null) return { noCi: true };
  const names = isObject(workflows) && Array.isArray(workflows.entries) ? workflows.entries.map((e) => (isObject(e) ? e.name : undefined)) : undefined;
  return names !== undefined && !names.some((n) => typeof n === 'string' && /\.ya?ml$/i.test(n)) ? { noCi: true } : {};
}

// #264: GitHub runs no checks on a PR that conflicts with its base, so the wait reads the conflict; UNKNOWN is GitHub still computing, not one.
// #669: BEHIND only on a base requiring up-to-date branches; any other merge state, UNKNOWN included, is not behind
function mergeOf(alias: Alias): Pick<CiPrRead, 'base' | 'conflicting' | 'behind'> {
  return {
    ...(typeof alias.baseRefName === 'string' ? { base: alias.baseRefName } : {}),
    ...(alias.mergeable === 'CONFLICTING' ? { conflicting: true as const } : {}),
    ...(mergeState(alias.mergeStateStatus) === 'behind' ? { behind: true as const } : {}),
  };
}

// The output reaches the card and the Dev prompt: a sha that is not 7 hex characters is dropped, never shown
const SHORT_SHA = /^[0-9a-f]{7}$/;

// One commit's short sha when it has no verified signature (#669): a null signature or an isValid that is not true; none for a node with no oid
function shortUnsigned(node: unknown): string[] {
  const commit: Record<string, unknown> = isObject(node) && isObject(node.commit) ? node.commit : {};
  const signature: Record<string, unknown> = isObject(commit.signature) ? commit.signature : {};
  const { oid } = commit;
  const sha = typeof oid === 'string' && signature.isValid !== true ? oid.slice(0, 7) : '';
  return SHORT_SHA.test(sha) ? [sha] : [];
}

// #669: a signatures rule from branch protection (refUpdateRule) or from a ruleset (rules), which refUpdateRule does not always reflect
function requiresSignatures(alias: Alias): boolean {
  if (ruleOf(alias)?.requiresSignatures === true) return true;
  const rules = isObject(alias.baseRef) ? nodesOf(alias.baseRef.rules) : [];
  return rules.some((r) => isObject(r) && r.type === 'REQUIRED_SIGNATURES');
}

// #669: only a base requiring signatures judges the commits; absent or anything else keeps today's wait
function unsignedOf(alias: Alias): { unsigned?: string[] } {
  if (!requiresSignatures(alias)) return {};
  const unsigned = nodesOf(alias.signatures).flatMap(shortUnsigned);
  return unsigned.length > 0 ? { unsigned } : {};
}

/** Each PR's last commit and checks, alias p<i> for urls[i], each check as #758 reads it. A null or missing alias, one with no commit, and one
 * with a check checkOf cannot read have no entry: a skipped check could be the failed one, so the wait never reads it as passed. */
export function parseCi(urls: string[], data: unknown): CiPrRead[] {
  return urls.flatMap((url, i) => {
    const alias = aliasOf(data, i);
    const head = alias === undefined ? undefined : headOf(alias);
    if (alias === undefined || head === undefined) return [];
    let skipped = false;
    const read = (node: unknown): CiCheck => ({ ...checkOf(node), pr: url, ...runIdOf(node) });
    const checks = readable(nodesOf(headRollup(alias.headCommit)?.contexts), read, () => { skipped = true; });
    const permission = isObject(alias.repository) ? alias.repository.viewerPermission : undefined;
    const { required } = requiredOf(alias);
    const pr: CiPrRead = {
      url, head, ...mergeOf(alias), ...unsignedOf(alias), ...(required === undefined ? {} : { required }), checks, awaiting: awaitingOf(alias.headCommit), canPush: canPushOf(permission),
      ...noCiOf(alias.repository, required),
    };
    return skipped ? [] : [pr];
  });
}

/** Each PR's reviews in the same answer (#1184), apart from parseCi: a PR with a check it cannot read still gives its reviews. A null or missing
 * alias, or one with no review list, has no entry, so a failed read never counts as an approval; nor has one with a decision it cannot
 * read or, with none, a review it cannot read, which could be the one asking for changes. A dismissed review is neither. */
export function parseReviews(urls: string[], data: unknown): PrReviewsRead[] {
  return urls.flatMap((url, i): PrReviewsRead[] => {
    const alias = aliasOf(data, i);
    const list = alias?.latestOpinionatedReviews;
    if (alias === undefined || !isObject(list) || !Array.isArray(list.nodes)) return [];
    const reviews = list.nodes.flatMap((r: unknown) => (isObject(r) && typeof r.id === 'string' && typeof r.state === 'string' ? [{ id: r.id, state: r.state }] : []));
    const decision = decisionOf(alias.reviewDecision);
    if (decision === undefined && (alias.reviewDecision !== null || reviews.length < list.nodes.length)) return [];
    const changes = reviews.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.id);
    return [{ url, ...(decision === undefined ? {} : { decision }), changes, approvals: reviews.filter((r) => r.state === 'APPROVED').length }];
  });
}

/** A check's name against a stage's pattern: `*` is any run of characters, the rest literal, the whole name, case-insensitive. */
export function matches(name: string, pattern: string): boolean {
  const source = pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${source}$`, 'i').test(name);
}

/** The checks of one PR the stage counts, and whether required fell back to all. A required name or a pattern no check reports yet is a pending
 * entry named after it, so the count shows it. On GitLab (#790) required is every job without allow_failure, the rule it passes a pipeline by,
 * so nothing falls back: an MR whose every job is optional requires none. */
export function considered(read: CiPrRead, ciChecks: CiChecks, patterns: readonly string[] = []): { checks: CiCheck[]; fellBack: boolean } {
  const missing = (name: string): CiCheck => ({ name, pr: read.url, state: 'pending' });
  if (ciChecks === 'required' && read.byJob === true) return { checks: read.checks.filter((c) => c.optional !== true), fellBack: false };
  const required = read.required ?? [];
  if (ciChecks === 'all' || (ciChecks === 'required' && required.length === 0)) return { checks: read.checks, fellBack: ciChecks === 'required' };
  if (ciChecks === 'required') {
    return { checks: required.flatMap((name) => { const found = read.checks.filter((c) => c.name === name); return found.length > 0 ? found : [missing(name)]; }), fellBack: false };
  }
  const found = read.checks.filter((c) => patterns.some((p) => matches(c.name, p)));
  // #790: GitLab skips a job behind a failed one, which the list may not name: a named job that did not run counts the required ones that did not pass
  const causes = found.some((c) => c.skipped === true) ? read.checks.filter((c) => c.optional !== true && c.state !== 'success' && !found.includes(c)) : [];
  const unmatched = patterns.filter((p) => !read.checks.some((c) => matches(c.name, p))).map(missing);
  return { checks: [...found, ...causes, ...unmatched], fellBack: false };
}

// #914: the running block's order: finished first, then running, then queued
const RANK = { finished: 0, running: 1, queued: 2 } as const;
const rankOf = (c: StageCiCheck): number => (c.state !== 'pending' ? RANK.finished : c.startedAt === undefined ? RANK.queued : RANK.running);
const orderKey = (c: StageCiCheck): string => (c.state !== 'pending' ? c.completedAt ?? '' : c.startedAt ?? c.name);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0); // ISO strings in GitHub's one format sort as the instants
// A status context's targetUrl is any integration's text and becomes a link the user clicks: only https reaches the page
const isHttps = (url: string | undefined): url is string => url?.startsWith('https://') === true;

function stageCheck({ name, state, url, startedAt, queuedAt, at, blocked }: CiCheck): StageCiCheck {
  return {
    name: cleanName(name), state, ...(isHttps(url) ? { url } : {}), ...(startedAt === undefined ? {} : { startedAt }),
    ...(state !== 'pending' || queuedAt === undefined ? {} : { queuedAt }), // #598: the queue's clock, only while it waits
    ...(state === 'pending' || at === undefined ? {} : { completedAt: at }), ...(state === 'pending' && blocked === true ? { blocked } : {}),
  };
}

/** The considered checks as the running block lists them (#914): finished by end time, then running by start time, then queued by name. */
export function stageChecks(checks: readonly CiCheck[]): StageCiCheck[] {
  return checks.map(stageCheck).sort((a, b) => rankOf(a) - rankOf(b) || compare(orderKey(a), orderKey(b)) || compare(a.name, b.name));
}

// A PR with no counted check is done when it runs no CI (#11), or on GitLab when it has jobs and requires none (#790); else it still waits for one
const isSettled = (read: CiPrRead, counted: readonly CiCheck[]): boolean => counted.length > 0 || read.noCi === true || (read.byJob === true && read.checks.length > 0);

/** What a read means for the stage: failed as soon as a counted check is a failure; passed when every PR has counted checks, runs no CI (#11) or
 * requires no job (#790), and all are successes; else pending, with the count, whether no PR is open, and the pending names. fellBack: some PR's required fell back to all.
 * awaiting: nothing failed and a workflow waits for a maintainer's approval, which ends nothing (#854). checks: the considered ones, ordered for the running block (#914). */
export type CiVerdict =
  | { kind: 'pending'; done: number; total: number; waitingPr: boolean; pending: string[]; fellBack: boolean; checks: StageCiCheck[] }
  | { kind: 'passed'; fellBack: boolean }
  | { kind: 'failed'; failed: CiCheck[]; fellBack: boolean; checks: StageCiCheck[] }
  | { kind: 'awaiting'; workflows: string[]; fellBack: boolean; checks: StageCiCheck[] };

export function ciVerdict(reads: readonly CiPrRead[], stage: Pick<Stage, 'ciChecks' | 'checks'>): CiVerdict {
  const each = reads.map((r) => considered(r, stage.ciChecks ?? 'required', stage.checks));
  const fellBack = each.some((c) => c.fellBack);
  const checks = each.flatMap((c) => c.checks);
  const listed = stageChecks(checks); // #914: the same checks the count adds up, so the block's lines explain the card's n/total
  const failed = checks.filter((c) => c.state === 'failure');
  if (failed.length > 0) return { kind: 'failed', failed, fellBack, checks: listed };
  const workflows = [...new Set(reads.flatMap((r) => r.awaiting ?? []))]; // #854: GitHub ran nothing for them, so the counted checks cannot pass yet
  if (workflows.length > 0) return { kind: 'awaiting', workflows, fellBack, checks: listed };
  const pending = checks.filter((c) => c.state === 'pending').map((c) => c.name);
  const isDone = reads.length > 0 && pending.length === 0 && each.every((c, i) => isSettled(reads[i], c.checks));
  if (isDone) return { kind: 'passed', fellBack };
  return { kind: 'pending', done: checks.length - pending.length, total: checks.length, waitingPr: reads.length === 0, pending, fellBack, checks: listed };
}
