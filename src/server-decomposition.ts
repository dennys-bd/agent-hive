import { fileFs, machineCode } from './machine-fs.js';
import { type Machine, type MachineFor, MachineError } from './machine.js';
import type { Express, Request, Response } from 'express';
import { resultOf } from './activities.js';
import { activityParam, taskTarget } from './activity-routes.js';
import { taskWorkspace } from './config.js';
import { DONE_KEY, PR_KEY, type Recorded, type RecordedValue, decompositionPending, decompositionTarget, fileAddress, type ParsedDecomposition, parseDecomposition, recordedIssues, recordedNumbers } from './decomposition.js';
import { noteWrite, type NotedWrite } from './decomposition-log.js';
import { checkoutKind, checkoutPreview, type Delivery, deliverDecomposition, type DeliveryRead, githubDeliveryWords, readDelivery, refusalOf, sourceDeliveryWords } from './decomposition-deliver.js';
import { readRepository, writeDecomposition, type WriteOutcome, type WriteTarget } from './decomposition-write.js';
import { blocksOf, isWritable, qualifierOf, sourceRefusal, type SourceGoal, type WriteSource, writeSourceDecomposition, writesOwnSource, unqualified } from './decomposition-write-source.js';
import { type ApprovalMerger, afterWrite } from './approval-merge.js';
import { resumeWritten } from './decomposition-resume.js';
import { resolveActivityPath } from './ide.js';
import { PRESS_MESSAGE, pressOfBody } from './merge-step.js';
import type { Logger } from './log.js';
import type { GitlabAccess } from './gitlab/merge-requests.js';
import { issueOfLink } from './repos/issue-task.js';
import { originRepository } from './repos/repositories.js';
import { GITHUB_HOST } from './repo-host.js';
import { NOT_AWAITING_MESSAGE } from './server-approval.js';
import { accountRefusal, deliveryDeps, type HiveAnswer, hivePreview, mergesToo, writeHive } from './server-decomposition-hive.js';
import { activityFolders, MISSING_FILE_MESSAGE } from './server-files.js';
import type { Refusal } from './server-tasks.js';
import type { GithubOn } from './github-on.js';
import type { GqlJson } from './sources/github-gql.js';
import { fetchStatusField, type GithubSourceConfig } from './sources/github.js';
import { HIVE_SOURCE } from './tasks.js';
import type { Config, Decomposition, DecompositionPreview, DecompositionSource, Gql, HiveEvent, Source, SourceConfig, Stage, State, Task } from './types.js';
import { flatten } from './flows.js';

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_LARGE = 413;
const HTTP_SERVER_ERROR = 500; // a local read failed
const FILE_MAX = 256 * 1024; // bytes: a decomposition of 300 nodes is far below it
const HTTP_BAD_GATEWAY = 502; // GitHub refused a read or a write
const PATH = '/activities/:id/decomposition';
const NO_DECOMPOSITION_MESSAGE = 'tarefa sem decomposição no resultado';
const READ_MESSAGE = 'não foi possível ler o decomposition.md'; // fixed: Node's own text carries an absolute path
const TOO_LARGE_MESSAGE = 'o decomposition.md passa de 256 KB';
const WRITTEN_MESSAGE = 'a decomposição já foi escrita no GitHub';
const PROBLEMS_MESSAGE = 'decomposition.md tem problemas: corrija antes de criar as issues';
const NO_REPOSITORY_MESSAGE = 'o workspace não tem origin no GitHub';
const CHOICE_MESSAGE = 'source precisa ser uma source do GitHub e column uma opção do seu Status';
const NOT_MD_MESSAGE = 'a decomposição precisa ser um arquivo .md';
const WRITING_MESSAGE = 'as issues desta decomposição já estão sendo criadas';
const HIVE_TARGET_MESSAGE = 'a decomposição já começou a ser escrita no hive: continue por lá'; // #783, decision 6

/** What the decomposition's routes need (#865). */
export interface DecompositionRouteDeps {
  machineFor: MachineFor; // #158: the activity's machine; the goal's file and git run on it
  requireLive(res: Response): { state: State; runtime: { config: Pick<Config, 'comb' | 'gitlabHosts'>; sources: ReadonlyMap<string, Source> } } | undefined; // #832: sources, a Jira goal's own source writes it; #1053: gitlabHosts, the file's checkout's host

  dispatch(event: HiveEvent): Promise<unknown>; // each step's decompositionIssue, and decompositionPr (#1240)
  approvals: Pick<ApprovalMerger, 'finish'>; // #1240: the stage's end, once everything is written: markEpic (#556), approve or closeTask, the merge first where the stage asks
  latest(): State | undefined; // #783: the state after each hive step's dispatch, which checks the step landed
  githubOn: GithubOn; // gh api graphql --input - on the goal's machine (#1329), with its login, as the issue page's writes (#757)
  gitlabAccess: GitlabAccess; // #1053: a GitLab host's account: a checkout on GitLab reads its project and opens its merge request with it
  docsStayLocal(workspace: string | undefined): boolean; // #1352: the goal's workspace does not commit its docs, so the file is never pushed
  log: Logger; // #702: gh's words for a write that gave up on a transient error; the dialog shows its own copy
  sleep?(ms: number): Promise<void>; // the write's retry wait (#702); absent: a real timer. Tests pass a no-op
}

/** The deps once the goal's machine is known (#1329): exec, git remote get-url origin (a local goal's repository), the file's checkout and the
 * delivery's status, add, commit and push (#936); gql, the issues, the statuses and the PR. */
export type GoalRouteDeps = DecompositionRouteDeps & { exec: Machine['exec']; gql: GqlJson };
const onMachine = (deps: DecompositionRouteDeps, machine: Machine): GoalRouteDeps => ({ ...deps, exec: machine.exec, gql: deps.githubOn(machine.id).gqlJson });

export type Live = NonNullable<ReturnType<DecompositionRouteDeps['requireLive']>>;

// The goal as both routes read it: its task and result, its parsed file and the file's real path (#936: what its checkout is found from),
// where its issues go, and a GitHub goal's issue number
// #929: machine, the one the file is on; its checkout is read with its git and its paths
export interface Goal { task: Task; result: Record<string, unknown>; parsed: ParsedDecomposition; file: string; repository?: string; number?: number; key?: string; machine: Machine } // #832: key, a Jira goal's, read from its URL; such a goal has no number

const TRANSIENT_CODE = 'transient'; // #702: the dialog tells this refusal apart (parseJson attaches code, #797)

const refuse = (res: Response, refusal: Refusal, code?: string): void => {
  res.locals.code = code; // #1352: the log's line of a write that stops
  res.status(refusal.status).json({ error: refusal.message, ...(code === undefined ? {} : { code }) });
};

// A write that failed: a transient one logs gh's raw words, which the dialog replaces with its own copy (#702)
function refuseWrite(log: Logger, id: string, failed: Extract<WriteOutcome, { error: string }>, res: Response): void {
  if (failed.transient) log.warn(`decomposition #${id}: GitHub still failing after the retries: ${failed.error}`);
  refuse(res, { status: HTTP_BAD_GATEWAY, message: failed.error }, failed.transient ? TRANSIENT_CODE : undefined);
}
// #783: the body names the hive target
const isHiveChoice = (body: unknown): boolean => ((body ?? {}) as { source?: unknown }).source === HIVE_SOURCE;
const answer = (res: Response, hive: HiveAnswer): void => {
  if ('status' in hive) refuse(res, hive, hive.code);
  else res.json(hive);
};
const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));
// fetchStatusField takes the polling transport's shape; the Hive's login answers the same query through stdin
const asGql = (gql: GqlJson): Gql => (query, variables) => gql(query, variables ?? {});
const githubSources = (config: Pick<Config, 'comb'>): GithubSourceConfig[] => config.comb.sources.filter((s): s is GithubSourceConfig => s.type === 'github');

// The file the result names, wherever it is (#936: a docsRepo outside the worktree included), resolved as the file routes resolve it (#258,
// #697): absolute, or relative to the goal's worktree. Still under FILE_MAX, and a read failure keeps its fixed words
async function readDecompositionFile(config: Pick<Config, 'comb'>, target: { task: Task; activity: NonNullable<Parameters<typeof activityFolders>[1]['activity']> }, path: string, machine: Machine): Promise<{ text: string; file: string } | Refusal> {
  const folders = activityFolders(config, target, machine.paths);
  if ('status' in folders) return folders;
  const resolved = await resolveActivityPath({ ...folders, path, ...fileFs(machine) });
  if ('reason' in resolved) return { status: HTTP_NOT_FOUND, message: MISSING_FILE_MESSAGE };
  try {
    return { text: await machine.fs.readFile(resolved.file, { maxBytes: FILE_MAX, encoding: 'utf8' }), file: resolved.file };
  } catch (err) {
    const code = machineCode(err);
    if (code === MachineError.TOO_LARGE) return { status: HTTP_TOO_LARGE, message: TOO_LARGE_MESSAGE };
    if (code === MachineError.NOT_FILE) return { status: HTTP_NOT_FOUND, message: MISSING_FILE_MESSAGE };
    return { status: HTTP_SERVER_ERROR, message: READ_MESSAGE };
  }
}

// The machine of the activity a route serves; a refused target (unknown, local) reads the host's, and the route then refuses it
const goalMachine = (deps: DecompositionRouteDeps, current: Live, id: string): Machine => {
  const target = taskTarget(current.state, id);
  return deps.machineFor('status' in target ? {} : target.activity);
};

// The live task awaiting approval, its decomposition.md parsed, and where its issues go: the goal issue's repository, else a local goal's
// workspace origin (absent when it is not on GitHub)
async function readGoal(deps: GoalRouteDeps, current: Live, activityId: string, machine: Machine): Promise<Goal | Refusal> {
  const target = taskTarget(current.state, activityId);
  if ('status' in target) return target;
  if (!target.activity.approval) return { status: HTTP_CONFLICT, message: NOT_AWAITING_MESSAGE };
  const result = resultOf(current.state, target.task.item.itemId) ?? {};
  if (typeof result.decomposition !== 'string') return { status: HTTP_CONFLICT, message: NO_DECOMPOSITION_MESSAGE };
  if (!result.decomposition.endsWith('.md')) return { status: HTTP_CONFLICT, message: NOT_MD_MESSAGE };
  const read = await readDecompositionFile(current.runtime.config, target, result.decomposition, machine);
  if ('status' in read) return read;
  // #832, #1260: a goal in its own source (Jira, ClickUp) is named by its shown id, unqualified, and has no issue number; its repository is
  // still the workspace origin's, which the dialog shows
  const own = ownEntry(current.runtime.config, target.task);
  const key = writesOwnSource(own) ? unqualified(target.task.item.id, qualifierOf(own)) : undefined;
  const issue = key === undefined ? issueOfLink(target.task.item.url) : undefined;
  const repository = issue?.repository ?? (await originRepository({ exec: deps.exec }, taskWorkspace(current.runtime.config, target.task)?.path));
  return {
    task: target.task, machine, result, parsed: parseDecomposition(read.text), file: read.file, ...(key === undefined ? {} : { key }),
    ...(repository === undefined ? {} : { repository }), ...(issue ? { number: issue.number } : {}),
  };
}

/** The column a new issue goes to by default (#865): the first stage's first column of that source, else the source's first Status option. */
export function suggestedColumn(stages: Stage[], source: string, statuses: string[]): string | undefined {
  const cited = stages[0]?.from[source]?.[0];
  return cited !== undefined && statuses.includes(cited) ? cited : statuses[0];
}

// The GitHub sources the dialog offers, the goal's own first, each with its Status options read with the Hive's login
async function sourcesOf(config: Pick<Config, 'comb'>, gql: GqlJson, own?: string): Promise<DecompositionSource[]> {
  const ordered = [...githubSources(config)].sort((a, b) => Number(b.name === own) - Number(a.name === own));
  return Promise.all(ordered.map(async (source) => {
    const statuses = (await fetchStatusField(source.owner, source.number, asGql(gql))).options.map((o) => o.name);
    const column = suggestedColumn(flatten(config.comb.flows).stages, source.name, statuses);
    return { name: source.name, statuses, ...(column === undefined ? {} : { column }) };
  }));
}

// #832, #1260: a goal's issues go only into its own source (Jira, ClickUp), in one of its statuses, read as the create dialog reads them
async function ownSourceOf(current: Live, name: string): Promise<DecompositionSource[]> {
  const options = await current.runtime.sources.get(name)?.createOptions?.();
  if (options === undefined) return [];
  const column = suggestedColumn(flatten(current.runtime.config.comb.flows).stages, name, options.statuses);
  return [{ name, statuses: options.statuses, ...(column === undefined ? {} : { column }) }];
}

// What the dialog shows of the GitHub target's delivery, or why it cannot go; nothing once pr is recorded (read is then undefined)
function deliveryPreview(read: DeliveryRead | undefined, recorded: Recorded): Pick<DecompositionPreview, 'delivery' | 'deliveryRefusal'> {
  if (read === undefined) return {};
  return 'delivery' in read ? checkoutPreview(read.delivery, recorded) : { deliveryRefusal: errorMessage(read.error) };
}

function preview(goal: Goal, sources: DecompositionSource[], delivery: Pick<DecompositionPreview, 'delivery' | 'deliveryRefusal'>): DecompositionPreview {
  const { decomposition: d, problems, suggestions, warnings } = goal.parsed;
  const nodes = d?.nodes ?? [];
  return {
    ...(d ? { title: d.title } : {}), problems, warnings, suggestions, sources,
    issues: d === undefined ? 0 : nodes.length + (goal.number === undefined && goal.key === undefined ? 1 : 0), // a local goal's root issue too
    blockers: nodes.reduce((n, node) => n + node.blockedBy.length, 0),
    ...(goal.repository === undefined ? {} : { repository: goal.repository }), ...delivery,
  };
}

// What every write needs of the goal (#865): a decomposition not written yet, in a file with no problem
function pendingTree(goal: Goal): Decomposition | Refusal {
  if (!decompositionPending(goal.result)) return { status: HTTP_CONFLICT, message: WRITTEN_MESSAGE };
  return goal.parsed.decomposition ?? { status: HTTP_CONFLICT, message: PROBLEMS_MESSAGE };
}

// #783: what the GitHub target needs besides: no hive write under way, whose local numbers are no issue numbers (decision 6), and the
// goal's repository, which only this target needs (decision 17)
function githubRepository(goal: Goal): string | Refusal {
  if (decompositionTarget(goal.result) === HIVE_SOURCE) return { status: HTTP_CONFLICT, message: HIVE_TARGET_MESSAGE };
  return goal.repository ?? { status: HTTP_CONFLICT, message: NO_REPOSITORY_MESSAGE };
}

// The body's source (a GitHub source of the Comb) and column (one of its Status options), as the project's ids
async function choiceOf(config: Pick<Config, 'comb'>, gql: GqlJson, body: unknown): Promise<WriteTarget['project'] | Refusal> {
  const { source, column } = (body ?? {}) as { source?: unknown; column?: unknown };
  const found = githubSources(config).find((s) => s.name === source);
  if (!found || typeof column !== 'string') return { status: HTTP_BAD_REQUEST, message: CHOICE_MESSAGE };
  const field = await fetchStatusField(found.owner, found.number, asGql(gql));
  const option = field.options.find((o) => o.name === column);
  return option ? { projectId: field.projectId, fieldId: field.id, optionId: option.id } : { status: HTTP_BAD_REQUEST, message: CHOICE_MESSAGE };
}

type SourceAnswer = { ok: true } | Refusal;
const CHOICE: Refusal = { status: HTTP_BAD_REQUEST, message: CHOICE_MESSAGE };

// #832: the body names the goal's own source and one of its statuses; and no hive write is under way (decision 6)
async function sourceChoice(current: Live, goal: Goal, body: unknown): Promise<{ source: WriteSource; column: string } | Refusal> {
  if (decompositionTarget(goal.result) === HIVE_SOURCE) return { status: HTTP_CONFLICT, message: HIVE_TARGET_MESSAGE };
  const name = goal.task.item.source ?? '';
  const source = current.runtime.sources.get(name);
  const { source: chosen, column } = (body ?? {}) as { source?: unknown; column?: unknown };
  if (chosen !== name || typeof column !== 'string' || !isWritable(source) || source.createOptions === undefined) return CHOICE;
  return (await source.createOptions()).statuses.includes(column) ? { source, column } : CHOICE;
}

// As the GitHub target reads it: a read error is thrown (a 502), a refused delivery writes nothing, a file git ignores stays local (#741)
async function shippedOf(deps: GoalRouteDeps, current: Live, goal: Goal, recorded: Recorded): Promise<{ delivery?: Delivery } | Refusal> {
  if (recorded[PR_KEY] !== undefined) return {};
  const read = await readDelivery(goal.machine, deliveryDeps(deps, current, goal.task), goal.file);
  if ('error' in read) return accountRefusal(read.error); // #1053: no GitLab account is a 409; any other read error is thrown, a 502
  const refusal = refusalOf(read.delivery, recorded);
  if (refusal !== undefined) return { status: HTTP_CONFLICT, message: refusal };
  return read.delivery.checkout.ignored ? {} : { delivery: read.delivery };
}

// The goal's own source entry (#832, #1260): what decides its key, whether its blockers can be written and the delivery's words
const ownEntry = (config: Pick<Config, 'comb'>, task: Task): SourceConfig | undefined => config.comb.sources.find((s) => s.name === task.item.source);

// #832, #1260: a goal's write into its own source, in the spec's order: the checks, the delivery's refusal, the tree through the source, the delivery, then done
// and the stage's end (#1240)
async function writeSource(deps: GoalRouteDeps, current: Live, goal: Goal & { key: string }, d: Decomposition, activityId: string, body: unknown): Promise<SourceAnswer> {
  const own = ownEntry(current.runtime.config, goal.task);
  const chosen = await sourceChoice(current, goal, body);
  if ('status' in chosen) return chosen;
  const target: SourceGoal = { itemId: goal.task.item.itemId, key: goal.key };
  const refused = await sourceRefusal(chosen.source, d, target, blocksOf(own));
  if (refused !== undefined) return refused;
  const recorded = recordedIssues(goal.result);
  const shipped = await shippedOf(deps, current, goal, recorded);
  if ('status' in shipped) return shipped;
  const taskId = goal.task.item.itemId;
  const record = async (id: string, value: RecordedValue): Promise<void> => { await deps.dispatch({ type: 'decompositionIssue', taskId, id, value }); };
  const { delivery } = shipped;
  const address = delivery === undefined ? {} : { address: fileAddress(delivery.checkout.host, delivery.checkout.repository, delivery.docs.defaultBranch, delivery.checkout.path) };
  const written = await writeSourceDecomposition({ source: chosen.source, record }, d, { goal: target, column: chosen.column, ...address, qualifier: qualifierOf(own) }, recorded);
  if ('error' in written) return { status: written.status, message: written.error };
  const merge = mergesToo(deps, current, goal, body); // #1240
  const delivered = delivery === undefined ? undefined : await deliverDecomposition({ exec: goal.machine.exec, gql: deps.gql, record, gitlabAccess: deps.gitlabAccess, ...merge.deliver }, {
    checkout: delivery.checkout, repositoryId: delivery.docs.id, base: delivery.docs.defaultBranch, onDefault: delivery.onDefault,
    // readGoal set the key only when writesOwnSource held, so the 'jira' fallback is never taken; it keeps the type narrow
    ...sourceDeliveryWords(goal.key, goal.task.item.title, checkoutKind(delivery.checkout), writesOwnSource(own) ? own.type : 'jira'),
  }, recorded);
  if (delivered !== undefined) return { status: HTTP_BAD_GATEWAY, message: delivered };
  await record(DONE_KEY, written.root);
  return afterWrite(await deps.approvals.finish(activityId, merge.press())) ?? { ok: true };
}

// #783: a hive body takes writeHive's path; the rest is the GitHub target, unchanged.
// The write and the stage's end: the file's checkout resolved first (#936), so a file the Hive cannot deliver writes nothing; each step
// dispatched as decompositionIssue before the next; the file delivered and its PR recorded as pr, unless git ignores it (#741); `done` once everything is done; then the stage's end
// (#1240, approval-end.ts), past the approve route's guard. An error is a 502 with GitHub's words, and the steps done stay
async function write(base: DecompositionRouteDeps, current: Live, activityId: string, body: unknown, res: Response): Promise<void> {
  const machine = goalMachine(base, current, activityId);
  const deps = onMachine(base, machine); // the goal's git and gh run on its machine
  const goal = await readGoal(deps, current, activityId, machine);
  if ('status' in goal) return refuse(res, goal);
  const tree = pendingTree(goal);
  if ('status' in tree) return refuse(res, tree);
  if (pressOfBody(body) === undefined) return refuse(res, { status: HTTP_BAD_REQUEST, message: PRESS_MESSAGE }); // #1240: before anything is written
  if (isHiveChoice(body)) return answer(res, await writeHive(deps, current, goal, tree, activityId, body)); // #783: the hive target's own path
  if (goal.key !== undefined) return answer(res, await writeSource(deps, current, { ...goal, key: goal.key }, tree, activityId, body)); // #832, #1260: a goal in its own source writes its tree there
  const repository = githubRepository(goal);
  if (typeof repository !== 'string') return refuse(res, repository);
  const project = await choiceOf(current.runtime.config, deps.gql, body);
  if ('status' in project) return refuse(res, project);
  const taskId = goal.task.item.itemId;
  const record = async (id: string, value: RecordedValue): Promise<void> => { await deps.dispatch({ type: 'decompositionIssue', taskId, id, value }); };
  const recorded = recordedNumbers(goal.result);
  // Once pr is recorded nothing is delivered, so the checkout is not read: a moved or removed one cannot block finishing `done`
  const read = recorded[PR_KEY] === undefined ? await readDelivery(goal.machine, deliveryDeps(deps, current, goal.task), goal.file) : undefined;
  if (read !== undefined && 'error' in read) return refuse(res, accountRefusal(read.error)); // #1053: no GitLab account is a 409; any other read error is thrown, the 502 with its words as before
  const delivery = read?.delivery;
  const refusal = delivery === undefined ? undefined : refusalOf(delivery, recorded); // before any issue: a refused delivery writes nothing
  if (refusal !== undefined) return refuse(res, { status: HTTP_CONFLICT, message: refusal });
  // #741: a file git ignores stays local: no Design: link points at it and nothing is committed, pushed or opened as a PR
  const shipped = delivery?.checkout.ignored === true ? undefined : delivery;
  const issues = delivery !== undefined && delivery.checkout.host === GITHUB_HOST && delivery.checkout.repository === repository ? delivery.docs : await readRepository(deps.gql, repository);
  const target: WriteTarget = {
    repository: repository, repositoryId: issues.id, project,
    // no address, no Design: link: a file that stays local, or a recorded pr, by when every issue is written
    ...(shipped === undefined ? {} : { address: fileAddress(shipped.checkout.host, shipped.checkout.repository, shipped.docs.defaultBranch, shipped.checkout.path) }),
    ...(goal.number === undefined ? {} : { goal: goal.number }),
  };
  const written = await writeDecomposition({ gql: deps.gql, record, sleep: deps.sleep }, tree, target, recorded);
  if ('error' in written) return refuseWrite(deps.log, goal.task.item.id, written, res);
  const merge = mergesToo(deps, current, goal, body); // #1240
  const delivered = shipped === undefined ? undefined : await deliverDecomposition({ exec: goal.machine.exec, gql: deps.gql, record, gitlabAccess: deps.gitlabAccess, ...merge.deliver }, {
    checkout: shipped.checkout, repositoryId: shipped.docs.id, base: shipped.docs.defaultBranch, onDefault: shipped.onDefault, ...githubDeliveryWords(repository, written.root, checkoutKind(shipped.checkout)),
  }, recorded);
  if (delivered !== undefined) return refuse(res, { status: HTTP_BAD_GATEWAY, message: delivered });
  await record(DONE_KEY, written.root);
  const held = afterWrite(await deps.approvals.finish(activityId, merge.press()));
  if (held !== undefined) return refuse(res, held, held.code); // #1240: the issues are created and stay; approving goes on from here
  res.json({ ok: true });
}

// #1352: the write's lines in hive.log, by the target the press asks for; none for an activity with no task, which is refused before any write
function noteOf(deps: DecompositionRouteDeps, current: Live, activityId: string, body: unknown): NotedWrite | undefined {
  const target = taskTarget(current.state, activityId);
  if ('status' in target) return undefined;
  const { item } = target.task;
  const own = ownEntry(current.runtime.config, target.task);
  const to = isHiveChoice(body) ? HIVE_SOURCE : writesOwnSource(own) ? own.type : 'github';
  return noteWrite(deps.log, deps.dispatch, { id: item.id, target: to, recorded: recordedIssues(resultOf(current.state, item.itemId)) });
}

/** The decomposition's confirm (#865): GET reads the goal's decomposition.md for the dialog, POST writes it to GitHub with the Hive's own
 * login and ends the stage. One write per activity at a time: two quick presses never create issues twice. */
export function registerDecompositionRoutes(app: Express, deps: DecompositionRouteDeps): void {
  const writing = new Set<string>();
  app.get(PATH, async (req: Request, res: Response) => {
    const current = deps.requireLive(res);
    if (!current) return;
    try {
      const machine = goalMachine(deps, current, activityParam(req));
      const on = onMachine(deps, machine);
      const goal = await readGoal(on, current, activityParam(req), machine);
      if ('status' in goal) return refuse(res, goal);
      const recorded = recordedIssues(goal.result);
      // #783: read once, for both targets; nothing once pr is recorded
      const read = recorded[PR_KEY] === undefined ? await readDelivery(goal.machine, deliveryDeps(on, current, goal.task), goal.file) : undefined;
      const name = goal.task.item.source ?? '';
      const sources = goal.key === undefined ? await sourcesOf(current.runtime.config, on.gql, goal.task.item.source) : await ownSourceOf(current, name);
      const shown = preview(goal, sources, deliveryPreview(read, recorded));
      const target = decompositionTarget(goal.result); // #783: answered whatever hiveSource is, so a write under way stays locked
      res.json({ ...shown, ...(target === undefined ? {} : { target }), ...(current.runtime.config.comb.hiveSource ? { hive: hivePreview(current.state, goal, read) } : {}) });
    } catch (err) {
      refuse(res, { status: HTTP_BAD_GATEWAY, message: errorMessage(err) });
    }
  });
  app.post(PATH, async (req: Request, res: Response) => {
    const current = deps.requireLive(res);
    if (!current) return;
    const activityId = activityParam(req);
    if (writing.has(activityId)) return refuse(res, { status: HTTP_CONFLICT, message: WRITING_MESSAGE });
    writing.add(activityId);
    let noted: NotedWrite | undefined;
    try {
      const resumed = await resumeWritten(deps, current.state, activityId, req.body); // #1352: all written, so only the approval's end is left
      if (resumed !== undefined) return answer(res, resumed);
      noted = noteOf(deps, current, activityId, req.body);
      await write(noted === undefined ? deps : { ...deps, dispatch: noted.dispatch }, current, activityId, req.body, res);
    } catch (err) {
      refuse(res, { status: HTTP_BAD_GATEWAY, message: errorMessage(err) });
    } finally {
      writing.delete(activityId);
      noted?.ended(res.statusCode, (res.locals as { code?: string }).code);
    }
  });
}
