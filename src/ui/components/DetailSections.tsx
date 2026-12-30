import { XIcon } from 'lucide-react';
import { toast } from '@/lib/toast';
import { type MouseEvent, type ReactNode, useState } from 'react';
import { agentName, ranAgent } from '../../agents';
import { agentWords, fullIdentity, identityOf } from '../../session-name';
import { isApprovalMerging } from '../../on-approve';
import { heldIdentity, liveRuns, openFeedbackSession, startMode } from '../../task-runs';
import { activityOf, prsOf, recordWithSession, workIdOf } from '../../activities';
import { taskTotals } from '../../record-kit';
import { parentOf } from '../../task-tree';
import { continuable, SESSION_ID_CHARS, sessionsOf, taskLabel, workersOf } from '../../tasks';
import { prGroups, prNumber, repoName, type PrGroup, type PrLine } from '../../pull-requests';
import type { Task, TaskFile, TaskUsage, Session, OpenResult, State, UsagePart } from '../../types';
import { inFlow } from '../../tasks';
import { STATUS_TEXT, type TaskState } from '@/lib/status';
import { baseText } from '@/components/ForkSyncNotice';
import { act, actThen, attachRun } from '@/components/actions';
import { ApprovalActions, ApprovalVerdict } from '@/components/ApprovalActions';
import { CommandsLine } from '@/components/CommandsProgress';
import { SessionName } from '@/components/SessionLabel';
import { StartHoldLines, useStartWord } from '@/components/StartHold';
import { Confirm } from '@/components/Confirm';
import { RestartDialog } from '@/components/RestartDialog';
import { type OpenPr, useOpenFile, useOpenIssue, useOpenPr, useOpenRun, useOpenStarted } from '@/components/terminal-tabs';
import { Button } from '@/components/ui/button';
import { statusText, t } from '@/i18n';
import { postJson } from '@/lib/api';
import { sessionPath } from '@/lib/copy-targets';
import { isMarkdownPath } from '@/lib/doc-links';
import { byYou } from '@/lib/picks';
import { stageStopPath } from '@/lib/stage-stop';
import { stateWord } from '@/lib/state-word';
import { answerableActivity, backoffUntil, isPrOpen, type TaskStateInput, taskState } from '@/lib/task-state';
import { backoffLabel, clock, compact, fmt } from '@/lib/usage';
import { shownSize } from '@/lib/xterm-setup';
import { baseName } from '../../base-name';

const MUTED = 'text-muted-foreground';

// Literal per-status strings, as STATUS_BORDER's, so Tailwind sees each class: the border in the status colour and the fill at 12%
const STATUS_BOX: Record<TaskState, string> = {
  new: 'border-empty bg-empty/12',
  empty: 'border-empty bg-empty/12', working: 'border-working bg-working/12', waiting: 'border-waiting bg-waiting/12',
  approval: 'border-review bg-review/12', external: 'border-external bg-external/12', backoff: 'border-backoff bg-backoff/12',
};

/** The task's state in the status box's words (#663, #805, #1268): parada when stopped with no open PR, backoff with its wait, else the word
 * every surface outside the card reads, but review over a refused merge, whose list says what stopped (#1240); the timeline's live line reads
 * the same one (#961), so the two never word it apart. */
export function statusWord(task: Task, state: TaskStateInput, now: number): string {
  const status = taskState(task, state);
  if (status === 'backoff') return backoffLabel(backoffUntil(task, state), now);
  if (status === 'approval') return statusText(status);
  return status === 'empty' && !isPrOpen(task, state) ? t('detail.stopped') : stateWord(task, state).text;
}

/** That word's colour. */
export const statusTone = (task: Task, state: TaskStateInput): string =>
  (taskState(task, state) === 'approval' ? STATUS_TEXT.approval : stateWord(task, state).className);

// Under Atividades, each live session of the task: what it is (#1267), its short id, how long it has run and its tokens so far
function RunLines({ task, state }: { task: Task; state: Work }) {
  const now = Date.now();
  const sessions = sessionsOf(state, task.item.itemId);
  return workersOf(state, task).filter((worker) => worker.sessionId !== undefined).map((worker) => {
    const who = heldIdentity(worker.sessionId, sessions, ranAgent(worker), worker.launch);
    const age = worker.startedAt === undefined ? [] : [t('detail.ago', { time: compact(now - Date.parse(worker.startedAt)) })];
    const parts = [agentWords(who), worker.sessionId?.slice(0, SESSION_ID_CHARS), ...age, `${fmt(worker.tokens ?? 0)} tokens`];
    return <p key={worker.id} className={`${MUTED} text-xs`}>{parts.join(' · ')}</p>;
  });
}

// continuar and reiniciar etapa… on a task whose stage can go on and nothing runs (#580): the task's button and the task menu's item,
// offered under the conditions their routes answer (no live run on the task, none on the stage's session). The dialog outlives the
// buttons: its restart takes a worker at once, which hides them before its answer hands the task over (#457)
function StoppedActions({ task, state }: { task: Task; state: State }) {
  const [isRestarting, setIsRestarting] = useState(false);
  const opener = useOpenStarted();
  const mode = startMode(task, state);
  const offer = typeof mode === 'object' && mode.live === undefined && liveRuns(task, state).length === 0 ? mode : undefined;
  const started = (): void => opener?.(task.item.itemId);
  const work = `/activities/${encodeURIComponent(workIdOf(state, task.item.itemId) ?? '')}`; // the live activity, else a deleted one's record a continue resumes from (#629)
  return (
    <>
      {offer && (
        <div className="flex gap-1.5">
          {offer.continue && <Button type="button" size="xs" onClick={() => void actThen(`${work}/continue`, started, { size: shownSize() })}>{t('task.continue')}</Button>}
          {offer.restart && (
            <Button type="button" size="xs" variant="outline" className="text-destructive hover:text-destructive" onClick={() => setIsRestarting(true)}>
              {t('task.restartStage')}
            </Button>
          )}
        </div>
      )}
      {isRestarting && <RestartDialog task={task} state={state} onStarted={started} onClose={() => setIsRestarting(false)} />}
    </>
  );
}

// parar on a wait something outside holds (#1268): the card has no button there, and one held by CI and the approval may never move by itself.
// Not while the approval merges: what is under way is the host's
function StopWait({ task, state }: { task: Task; state: State }) {
  const live = activityOf(state, task.item.itemId);
  const path = live === undefined || isApprovalMerging(live) || taskState(task, state) !== 'external' ? undefined : stageStopPath(live);
  if (path === undefined) return null;
  return <Button type="button" size="xs" variant="outline" className="self-start" onClick={() => void act(path)}>{t('running.stop')}</Button>;
}

/** The status box (redesign 06): the status word and the stage, then under Atividades the running sessions, and while the approval is the
 * user's to answer its actions (#268, #829: never while a session of the task works, waits or backs off; the user answers there), keyed by
 * `since` so a new stage end mounts an empty feedback box; on a stopped task the time since the stop, continuar and reiniciar etapa… (#580). */
export function StatusBox({ task, state, isActivity, onOpenTask }: { task: Task; state: State; isActivity: boolean; onOpenTask?(itemId: string): void }) {
  const status = taskState(task, state); // the task's state (#663): parada with its since-time when empty
  const live = activityOf(state, task.item.itemId);
  const answerable = answerableActivity(task, state);
  const startWord = useStartWord(task); // #1394: next, or that it does not start; the timeline keeps the state's own word
  const word = startWord ?? statusWord(task, state, Date.now()); // #805
  const { title } = stateWord(task, state);
  // Since the stop (#580): refreshed by each state broadcast, no timer of its own; a task stopped before stoppedAt existed reads as before
  const stoppedAt = live?.stoppedAt;
  const since = status === 'empty' && stoppedAt !== undefined ? [compact(Math.max(0, Date.now() - Date.parse(stoppedAt)))] : [];
  return (
    <section aria-label={word} className={`flex flex-col gap-2.5 rounded-lg border p-2.5 ${STATUS_BOX[status]}`}>
      <div className="flex items-center gap-2 text-xs">
        <span className={`font-medium ${startWord === undefined ? statusTone(task, state) : MUTED}`} title={title}>{word}</span>
        <span className={`ml-auto ${MUTED}`}>{[...(inFlow(task) ? [t('detail.stage', { stage: task.stage })] : []), ...since].join(' · ')}</span>
      </div>
      <StartHoldLines task={task} state={state} onOpenTask={onOpenTask} />
      {answerable?.approval && <ApprovalVerdict key={`verdict:${task.item.itemId}:${answerable.approval.since}`} task={task} state={state} approval={answerable.approval} />} {/* #693: under the head, a new stage end mounts it closed; #763: a key of its own, never the actions' */}
      {isActivity && <RunLines task={task} state={state} />}
      <CommandsLine task={task} state={state} /> {/* #755: a commands stage's progress or failure, with ver saída; a wait's CI is the word above (#1268) */}
      {answerable && <ApprovalActions key={`actions:${task.item.itemId}:${answerable.approval?.since ?? ''}`} task={task} state={state} activity={answerable} openSession={openFeedbackSession(task, state) !== undefined} />}
      <StopWait task={task} state={state} />
      <StoppedActions task={task} state={state} />
    </section>
  );
}

// A GitHub issue reads repo#n; any other URL its task id
function issueName(task: Task): string {
  const match = /github\.com\/[^/]+\/([^/]+)\/issues\/(\d+)/.exec(task.item.url);
  return match ? `${match[1]}#${match[2]}` : task.item.id;
}

// The issue row's value (#895): its page through the dock's opener, else the source's item as any link opens. A local task has no row at all
function IssueValue({ task }: { task: Task }) {
  return <OpenerLink url={task.item.url} opener={useOpenIssue()} className="truncate">{issueName(task)}</OpenerLink>;
}

// A PR's link (#207, #758): its page through the dock's opener, else GitHub, as any link opens
function PrLink({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  return <OpenerLink url={url} opener={useOpenPr()} className={className}>{children}</OpenerLink>;
}

function OpenerLink({ url, opener, className, children }: { url: string; opener?: OpenPr; className?: string; children: ReactNode }) {
  const open = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (opener === undefined) return;
    event.preventDefault();
    opener(url);
  };
  return <a href={url} target="_blank" rel="noreferrer" className={className} onClick={open}>{children}</a>;
}

/** What the panel's sections read of the State (#629): the workers, the activities they point at and the records. */
type Work = Pick<State, 'workers' | 'activities' | 'activityRecords'>;

// A PR line's unlink (#1082): a ghost X the line shows on hover or focus, always in the Tab order. It asks first; a refusal stays in the
// dialog with the route's words. The PR leaves the task's records only: nothing changes on its host
function PrUnlink({ task, url }: { task: Task; url: string }) {
  const [error, setError] = useState<string>();
  const n = prNumber(url);
  async function unlink(): Promise<void> {
    try {
      await postJson(`/tasks/${encodeURIComponent(task.item.itemId)}/prs/unlink`, { url });
    } catch (err) {
      setError((err as Error).message);
      throw err; // keeps the dialog open (DialogBase)
    }
  }
  return (
    <Confirm
      danger title={t('prs.unlink.title', { n })} message={<span className="break-all">{t('prs.unlink.message', { url })}</span>}
      confirmLabel={t('prs.unlink.confirm')} onConfirm={unlink} error={error} onOpenChange={() => setError(undefined)}
      trigger={(
        <Button
          type="button" size="icon-xs" variant="ghost" aria-label={t('prs.unlink', { n })}
          className="-my-1 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <XIcon />
        </Button>
      )}
    />
  );
}

// k/n, the number linking to the PR and its state (#698); then another repository's name, or on an open PR the PR it targets; then its unlink (#1082)
function PrLineText({ task, line, repo }: { task: Task; line: PrLine; repo?: string }) {
  const { pr, position, base } = line;
  const tail = repo ?? (pr.state === 'open' && base !== undefined ? t('prs.base', { n: prNumber(base) }) : undefined);
  return (
    <span className="group flex min-w-0 items-center gap-1">
      <span className="truncate">
        {position && `${position.k}/${position.total} `}
        <PrLink url={pr.url}>{`#${prNumber(pr.url)}`}</PrLink>
        {` · ${t(`detail.pr.${pr.state}`)}${tail === undefined ? '' : ` · ${tail}`}`}
      </span>
      <PrUnlink task={task} url={pr.url} />
    </span>
  );
}

// One repository's PRs (#698): another repository's after a separator; a group with slices under its header
function PrGroupLines({ task, group }: { task: Task; group: PrGroup }) {
  return (
    <>
      {!group.own && <hr className="my-1 border-t" />}
      {group.type !== undefined && <span className={MUTED}>{`${t(`prs.type.${group.type}`)} · ${t('prs.merged', { x: group.merged, y: group.slices })}`}</span>}
      {group.lines.map((line) => <PrLineText key={line.pr.url} task={task} line={line} repo={group.own ? undefined : repoName(group.repo)} />)}
    </>
  );
}

// Every PR the task's workers opened (#207), grouped by repository in merge order (#698), with the state the last poll read
function PrValue({ task, state }: { task: Task; state: Work }) {
  const groups = prGroups(prsOf(state, task.item.itemId), task.item.facets?.repository);
  if (groups.length === 0) return <span className={MUTED}>{t('detail.noPr')}</span>;
  return <div className="flex min-w-0 flex-col">{groups.map((group) => <PrGroupLines key={group.repo} task={task} group={group} />)}</div>;
}

// A usage's working time (the waiting left out, #248) and tokens: the total's line and each part's, so the lines add up to it on screen
const usageText = (u: Pick<TaskUsage, 'tokens' | 'ms' | 'waitingMs'>): string => t('detail.total', { time: compact(u.ms - u.waitingMs), tokens: fmt(u.tokens) });

// A part's name (#617): a commands stage runs no agent, a free session no stage, and usage saved before the breakdown has neither
function partName({ stage, agent }: UsagePart): string {
  if (stage === undefined) return agent === undefined ? t('detail.usage.before') : `${t('detail.freeSession')} · ${agentName(agent)}`;
  return agent === undefined ? stage : `${stage} · ${agentName(agent)}`;
}

// The total row's value (#248, #617): a button that expands the parts below it, one line per stage and agent in the order the task first
// ran them, collapsed by default. Running runs count in both, so the lines move with the main window's tick as the total does
function TotalValue({ task, state }: { task: Task; state: Work }) {
  const [isOpen, setIsOpen] = useState(false);
  const total = taskTotals(state, task, Date.now());
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <Button
        type="button" variant="link" size="xs" aria-expanded={isOpen} title={t(isOpen ? 'detail.total.collapse' : 'detail.total.expand')}
        className="h-auto p-0 font-normal text-foreground" onClick={() => setIsOpen((open) => !open)}
      >
        {usageText(total)}
      </Button>
      {isOpen && (
        <ul className={`flex min-w-0 flex-col ${MUTED}`}>
          {total.parts.map((part) => <li key={JSON.stringify([part.stage, part.agent])} className="truncate">{`${partName(part)} · ${usageText(part)}`}</li>)}
        </ul>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className={MUTED}>{label}</dt>
      <dd className="flex min-w-0">{children}</dd>
    </>
  );
}

// The parent row's value (#36): the parent's "#id title", opening its details as a click on its card does. Link-styled, in the links' colour
function ParentValue({ parent, onOpenTask }: { parent: Task; onOpenTask(itemId: string): void }) {
  return (
    <Button type="button" variant="link" size="xs" className="h-auto min-w-0 justify-start p-0 font-normal text-review" onClick={() => onOpenTask(parent.item.itemId)}>
      <span className="truncate">{taskLabel(parent)}</span>
    </Button>
  );
}

// Who starts the task; with its auto on and a priority, who put it first or last (#1394)
function startText(task: Task): string {
  if (!task.auto) return t('detail.start.byYou');
  const who = byYou(task);
  return who === undefined ? t('detail.start.auto') : `${t('flow.auto')} · ${who}`;
}

// hasPrs (#65): false on an issue page, whose block lists the task's PRs under the this issue box
interface MetaGridProps { task: Task; state: Work & Pick<State, 'tasks'>; isActivity: boolean; onOpenTask?(itemId: string): void; hasPrs?: boolean }

/** The metadata grid (redesign 06): who starts the task, its PRs, the issue, the parent task (#36: only with one in the list and a way to open
 * it), the branch and the totals; narrower labels under Atividades. On an issue page the PRs are the page's block (#65). */
export function MetaGrid({ task, state, isActivity, onOpenTask, hasPrs = true }: MetaGridProps) {
  const columns = isActivity ? 'grid-cols-[56px_minmax(0,1fr)]' : 'grid-cols-[72px_minmax(0,1fr)]';
  const sync = activityOf(state, task.item.itemId)?.sync;
  const parent = parentOf(state.tasks, task.item.itemId);
  return (
    <dl className={`grid ${columns} gap-x-2 gap-y-1.5 text-xs`}>
      <Row label={t('detail.start')}>{startText(task)}</Row>
      {hasPrs && <Row label={t('detail.prs')}><PrValue task={task} state={state} /></Row>}
      {!task.created && <Row label={t('detail.issue')}><IssueValue task={task} /></Row>}
      {parent && onOpenTask && <Row label={t('detail.parent')}><ParentValue parent={parent} onOpenTask={onOpenTask} /></Row>}
      <Row label={t('detail.branch')}><span className="truncate font-mono">{activityOf(state, task.item.itemId)?.branch ?? '—'}</span></Row>
      {sync && <Row label={t('detail.base')}><span className="truncate font-mono">{baseText(sync)}</span></Row>}
      <Row label={t('detail.totalLabel')}><TotalValue task={task} state={state} /></Row>
    </dl>
  );
}

// '' = a task saved before the list had dates; a free session is named first, before any stage a feedback run gave it (#812)
const historyOf = (s: Session, locale: string): string =>
  [s.free ? t('detail.freeSession') : '', s.stages.join(' → '), s.lastUsedAt === '' ? '' : clock(s.lastUsedAt, locale), s.repo ? t('detail.repoSession') : ''].filter(Boolean).join(' · ');

interface SessionRowProps { session: Session; history: string; isOffered: boolean; onOpen(): void; onClear(): void }

// One session (#1267): its name first, then its stages and time, which are cut first; the tooltip says the whole line
function SessionRow({ session, history, isOffered, onOpen, onClear }: SessionRowProps) {
  const who = identityOf(session);
  const whole = [fullIdentity(who), history].filter(Boolean).join(' · ');
  return (
    <li title={whole} className="flex items-center gap-2">
      <SessionName who={who} title={whole} />
      <span className={`min-w-0 flex-1 truncate ${MUTED}`}>{history}</span>
      {isOffered
        ? (
          <>
            <Button type="button" variant="link" size="xs" className="h-auto p-0 text-review" onClick={onOpen}>{t('detail.openSession')}</Button>
            <Button type="button" variant="link" size="xs" className={`h-auto p-0 ${MUTED}`} onClick={onClear}>{t('detail.clearSession')}</Button>
          </>
        )
        : <span className={`whitespace-nowrap ${MUTED}`}>{t('detail.sessionHeld')}</span>}
    </li>
  );
}

// The task's agent sessions (#236), oldest first: what each is (#1267), the stages it ran in and when the Hive last put it to work. Each one a worker
// may resume gets abrir (#208), whose run attaches at once (#249), and limpar (#304), one click, no confirm; one a live run holds reads aberta.
export function SessionsList({ task, state, locale }: { task: Task; state: Work; locale: string }) {
  const openRun = useOpenRun();
  const sessions = sessionsOf(state, task.item.itemId);
  if (sessions.length === 0) return null;
  const offered = new Set(continuable(task, state).map((s) => s.id));
  // under the session's record, a deleted activity's too (#629)
  const route = (id: string, action: 'open' | 'clear'): string =>
    `${sessionPath({ activityId: recordWithSession(state, task.item.itemId, id)?.id ?? '', sessionId: id })}/${action}`;
  const open = (id: string): void => {
    act<OpenResult>(route(id, 'open'), { size: shownSize() }).then((result) => { if (result) attachRun(result, task, 'session', openRun); });
  };
  return (
    <section aria-label={t('detail.sessions')} className="flex flex-col gap-1.5 text-xs">
      <h3 className={MUTED}>{t('detail.sessions')}</h3>
      <ul className="flex flex-col gap-1.5">
        {sessions.map((s) => (
          <SessionRow key={s.id} session={s} history={historyOf(s, locale)} isOffered={offered.has(s.id)} onOpen={() => open(s.id)} onClear={() => void act(route(s.id, 'clear'))} />
        ))}
      </ul>
    </section>
  );
}

const PREVIEW = { preview: true } as const;

/** What the task produced so far (redesign 06): the files of its result (#258), a markdown one opening rendered in the preview pane (#697),
 * any other in the editor pane. Its PRs stay in the PRs field, which carries their state, and are not repeated here (#809). Hidden
 * while it has no file. */
export function ResultsList({ task, files }: { task: Task; files: TaskFile[] }) {
  const openFile = useOpenFile();
  if (files.length === 0) return null;
  const open = (path: string): void => {
    // The dock refuses a deleted activity's file (the IDE is gone, #818): say so rather than do nothing
    if (openFile?.(task.item.itemId, path, undefined, isMarkdownPath(path) ? PREVIEW : undefined) === false) toast.error(t('detail.resultGone'));
  };
  const row = 'grid grid-cols-[56px_minmax(0,1fr)] gap-2';
  return (
    <section aria-label={t('detail.results')} className="flex flex-col gap-1.5 text-xs">
      <h3 className={MUTED}>{t('detail.results')}</h3>
      {files.map((f) => (
        <div key={f.key} className={row}>
          <span className={`truncate ${MUTED}`}>{f.key}</span>
          <Button
            type="button" variant="link" size="xs" title={f.path} className="h-auto min-w-0 justify-start p-0 font-mono text-review"
            onClick={() => open(f.path)}
          >
            <span className="truncate">{baseName(f.path)}</span>
          </Button>
        </div>
      ))}
    </section>
  );
}
