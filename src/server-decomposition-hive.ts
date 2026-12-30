// The hive target of the decomposition's routes (#783): what the preview answers of it and, below, the POST that writes the tree as hive
// tasks. server-decomposition.ts imports this file; it imports only types back, so there is no runtime cycle.
import { afterWrite } from './approval-merge.js';
import { isDeepStrictEqual } from 'node:util';
import { taskWorkspace } from './config.js';
import { HIVE_OFF_MESSAGE, ORIGIN_TAKEN_MESSAGE } from './create-task.js';
import { DONE_KEY, PR_KEY, type Recorded, type RecordedValue, decompositionTarget, fileAddress, recordedIssues, recordedNumbers, rootBody } from './decomposition.js';
import { checkoutKind, checkoutPreview, deliverDecomposition, type DeliverDeps, type Delivery, type DeliveryRead, type DeliveryReadDeps, hiveDeliveryWords, messageOf, NoGitlabAccountError, OffGithubError, readDelivery, refusalOf } from './decomposition-deliver.js';
import { type MergePress, pressOfBody } from './merge-step.js';
import { approvalMerges } from './on-approve.js';
import { entryStage, hiveEntries, type HiveWriteTarget, originTaken, suggestedEntry, writeHiveDecomposition } from './decomposition-write-hive.js';
import type { DecompositionRouteDeps, Goal, GoalRouteDeps, Live } from './server-decomposition.js';
import type { Refusal } from './server-tasks.js';
import { HIVE_SOURCE } from './tasks.js';
import { issueUrl } from './repos/issue-task.js';
import type { Decomposition, DecompositionHive, State, Task } from './types.js';

// git's stderr over Node's message, which carries the command and an absolute path; userinfo removed (security review of #783)
const errorMessage = messageOf;
// decision 4: a hive goal is the root of its own tree; any other goal gets a root task made from it
const isHiveGoal = (goal: Goal): boolean => goal.task.item.source === undefined;

/** #1053: what readDelivery takes: the Hive's GitHub login, the live config's GitLab hosts, read at this request, each host's account, and whether
 * the goal's workspace keeps its docs uncommitted (#1352). */
export const deliveryDeps = (deps: Pick<GoalRouteDeps, 'gql' | 'gitlabAccess' | 'docsStayLocal'>, current: Live, task: Task): DeliveryReadDeps => ({
  gql: deps.gql, gitlabHosts: current.runtime.config.gitlabHosts, gitlabAccess: deps.gitlabAccess,
  staysLocal: deps.docsStayLocal(taskWorkspace(current.runtime.config, task, current.state.tasks)?.name),
});

/** #1240: in a stage that merges, the decomposition's PR joins the task's, so the approval merges it with them: `press` is the body's, with the
 * commit this write delivered beside the ones the page showed. */
export function mergesToo(deps: Pick<DecompositionRouteDeps, 'dispatch'>, current: Live, goal: Goal, body: unknown): { deliver: Pick<DeliverDeps, 'opened'>; press(): MergePress | undefined } {
  const own = new Map<string, string>();
  const opened: DeliverDeps['opened'] = async (url, head) => {
    if (head !== undefined) own.set(url, head);
    await deps.dispatch({ type: 'decompositionPr', taskId: goal.task.item.itemId, url });
  };
  const press = (): MergePress | undefined => {
    const asked = pressOfBody(body);
    return asked && { ...asked, heads: { ...asked.heads, ...Object.fromEntries(own) } };
  };
  return { deliver: approvalMerges(current.state, goal.task) ? { opened } : {}, press };
}

/** #1053: no account for the checkout's GitLab host is the user's to fix: a 409 before any write, on every target. Any other read error is
 * rethrown, to the route's 502 as before. */
export function accountRefusal(error: unknown): Refusal {
  if (error instanceof NoGitlabAccountError) return { status: HTTP_CONFLICT, message: error.message };
  throw error;
}

// Decision 5: no checkout, or one off GitHub, keeps the file local under the hive; its path is the one in the checkout off GitHub, else the
// one the result names. Every other refusal is the GitHub target's. Nothing once pr is recorded (read is then undefined)
function hiveDelivery(goal: Goal, read: DeliveryRead | undefined): Pick<DecompositionHive, 'delivery' | 'deliveryRefusal'> {
  if (read === undefined) return {};
  if ('delivery' in read) return checkoutPreview(read.delivery, recordedIssues(goal.result));
  if (read.error instanceof OffGithubError) return { delivery: { path: read.error.path ?? String(goal.result.decomposition), local: true } };
  return { deliveryRefusal: errorMessage(read.error) };
}

/** The preview's hive part (#783, decisions 1 to 5 and 9). */
export function hivePreview(state: State, goal: Goal, read: DeliveryRead | undefined): DecompositionHive {
  const nodes = goal.parsed.decomposition?.nodes;
  const entry = suggestedEntry(state, goal.task);
  return {
    entries: hiveEntries(state.flows), ...(entry === undefined ? {} : { entry }),
    tasks: nodes === undefined ? 0 : nodes.length + (isHiveGoal(goal) ? 0 : 1),
    ...(isHiveGoal(goal) ? { preselected: true as const } : {}),
    ...hiveDelivery(goal, read),
    ...(originTaken(state, goal.task, recordedIssues(goal.result)) ? { refusal: ORIGIN_TAKEN_MESSAGE } : {}),
  };
}

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT = 409;
const HTTP_BAD_GATEWAY = 502;
const HIVE_CODE = 'hive'; // decomposition decision 4: the dialog tells a hive failure apart, as it does `transient`
const LOCAL_ITEM = 'local:'; // a hive task's itemId is local:<n>, the number `done` records (decision 11)
const GITHUB_HALFWAY_MESSAGE = 'a decomposição já começou a ser escrita no GitHub: continue por lá'; // decision 6
const ENTRY_MESSAGE = 'entry precisa ser uma das entradas oferecidas'; // decision 7

/** What a hive POST answers (#783): ok, or a refusal; a failure carries the `hive` code. */
export type HiveAnswer = { ok: true } | (Refusal & { code?: string });

// The hive source, decisions 6, 7 and 9, before anything is written: the stage the entry resolves to, or why not
function checkHive(current: Live, goal: Goal, body: unknown): { stage?: string } | Refusal {
  const recorded = recordedIssues(goal.result);
  if (!current.runtime.config.comb.hiveSource) return { status: HTTP_CONFLICT, message: HIVE_OFF_MESSAGE };
  if (decompositionTarget(goal.result) === undefined && Object.keys(recorded).length > 0) return { status: HTTP_CONFLICT, message: GITHUB_HALFWAY_MESSAGE };
  const { entry } = (body ?? {}) as { entry?: unknown };
  const chosen = hiveEntries(current.state.flows).find((offered) => isDeepStrictEqual(offered, entry));
  if (chosen === undefined) return { status: HTTP_BAD_REQUEST, message: ENTRY_MESSAGE };
  if (originTaken(current.state, goal.task, recorded)) return { status: HTTP_CONFLICT, message: ORIGIN_TAKEN_MESSAGE };
  const stage = entryStage(current.state.flows, chosen);
  return stage === undefined ? {} : { stage };
}

// The checkout the file is delivered from; none when it stays local (#741, decision 5) or pr is recorded; or the GitHub target's refusal.
// Any other read error is thrown, to the write's catch
async function shippedOf(deps: GoalRouteDeps, current: Live, goal: Goal, recorded: Recorded): Promise<Delivery | Refusal | undefined> {
  if (recorded[PR_KEY] !== undefined) return undefined;
  const read = await readDelivery(goal.machine, deliveryDeps(deps, current, goal.task), goal.file);
  if ('error' in read) {
    if (read.error instanceof OffGithubError) return undefined;
    return accountRefusal(read.error);
  }
  const refusal = refusalOf(read.delivery, recorded);
  if (refusal !== undefined) return { status: HTTP_CONFLICT, message: refusal };
  return read.delivery.checkout.ignored ? undefined : read.delivery;
}

// Decisions 8, 9 and 14: the goal's resolved workspace, a GitHub goal's root task, the Design: links only for a delivered file
function targetOf(current: Live, goal: Goal, d: Decomposition, stage: string | undefined, shipped: Delivery | undefined): HiveWriteTarget {
  const { item } = goal.task;
  const workspace = taskWorkspace(current.runtime.config, goal.task, current.state.tasks)?.name;
  return {
    goal: goal.task, prefix: current.runtime.config.comb.prefix,
    ...(isHiveGoal(goal) ? {} : { root: { title: item.title, body: rootBody(d), url: item.url, origin: item.itemId } }),
    ...(stage === undefined ? {} : { stage }), ...(workspace === undefined ? {} : { workspace }),
    ...(shipped === undefined ? {} : { address: fileAddress(shipped.checkout.host, shipped.checkout.repository, shipped.docs.defaultBranch, shipped.checkout.path) }),
  };
}

// Decision 15: the goal by its ref; a goal with no issue link is named by its display id
const refOf = (goal: Goal): string => (isHiveGoal(goal) || goal.number === undefined ? goal.task.item.id : `${goal.repository ?? ''}#${goal.number}`);

// #1053: a GitHub goal's issue link, which replaces its ref in a body read on GitLab
const linkOf = (goal: Goal): string | undefined =>
  (isHiveGoal(goal) || goal.number === undefined || goal.repository === undefined ? undefined : issueUrl(goal.repository, goal.number));

// Decision 16: 502 with the hive code; the words go to hive.log
function failed(deps: GoalRouteDeps, goal: Goal, message: string): HiveAnswer {
  deps.log.warn(`decomposition #${goal.task.item.id}: the hive write stopped: ${message}`);
  return { status: HTTP_BAD_GATEWAY, message, code: HIVE_CODE };
}

/** The hive write (#783): the checks and the delivery first, then the target recorded, the tree written, the file delivered and `done`
 * recorded with the root's local number; then the stage's end (#1240, approval-end.ts): a hive goal stamped the root epic, every goal approved,
 * never closed (decisions 11, 13). A refused press records nothing; a
 * failure leaves what was recorded for the next press. */
export async function writeHive(deps: GoalRouteDeps, current: Live, goal: Goal, d: Decomposition, activityId: string, body: unknown): Promise<HiveAnswer> {
  const checked = checkHive(current, goal, body);
  if ('status' in checked) return checked;
  const taskId = goal.task.item.itemId;
  const recorded = recordedIssues(goal.result);
  const record = async (id: string, value: RecordedValue): Promise<void> => { await deps.dispatch({ type: 'decompositionIssue', taskId, id, value }); };
  try {
    const shipped = await shippedOf(deps, current, goal, recorded);
    if (shipped !== undefined && 'status' in shipped) return shipped;
    // every check has passed, so a refused press never locks the target; still before the first createTask (decision 6)
    if (decompositionTarget(goal.result) === undefined) await deps.dispatch({ type: 'decompositionTarget', taskId, target: HIVE_SOURCE });
    const written = await writeHiveDecomposition({ dispatch: deps.dispatch, latest: deps.latest, record }, d, targetOf(current, goal, d, checked.stage, shipped), recordedNumbers(goal.result));
    if ('error' in written) return failed(deps, goal, written.error);
    const merge = mergesToo(deps, current, goal, body); // #1240
    const delivered = shipped === undefined ? undefined : await deliverDecomposition({ exec: goal.machine.exec, gql: deps.gql, record, gitlabAccess: deps.gitlabAccess, ...merge.deliver }, {
      checkout: shipped.checkout, repositoryId: shipped.docs.id, base: shipped.docs.defaultBranch, onDefault: shipped.onDefault, ...hiveDeliveryWords(refOf(goal), goal.task.item.title, checkoutKind(shipped.checkout), linkOf(goal)),
    }, recorded);
    if (delivered !== undefined) return failed(deps, goal, delivered);
    await record(DONE_KEY, Number(written.root.slice(LOCAL_ITEM.length)));
    return afterWrite(await deps.approvals.finish(activityId, merge.press())) ?? { ok: true };
  } catch (err) {
    return failed(deps, goal, errorMessage(err));
  }
}
