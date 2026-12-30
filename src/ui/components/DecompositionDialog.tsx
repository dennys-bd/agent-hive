import { type KeyboardEvent, useEffect, useState } from 'react';
import type { DecompositionHive, DecompositionPreview, DecompositionProblem, DecompositionSource, State, TaskEntry } from '../../types';
import { HIVE_SOURCE } from '../../tasks';
import { createdLine, mergingLine, MergeRow, refusedLine } from '@/components/DecompositionMerge';
import { ButtonKeyHint } from '@/components/KeyHint';
import { approvalMark } from '@/components/MergeToastHost';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { closeDecomposition, createLabel, type DecompositionChoice, type DecompositionWrite, lastChoice, useDecompositionWrite, useOpenDecomposition, writeDecomposition } from '@/hooks/use-decomposition-write';
import { t, tPlural } from '@/i18n';
import { getJson } from '@/lib/api';
import { approveTask } from '@/lib/approve';
import { usePressed } from '@/lib/approve-press';
import { type DialogMerge, dialogMerge, dialogMergeRows, mergeRepositories } from '@/lib/decomposition-merge';
import { readApprovalPrs, shownHeads } from '@/lib/approval-prs';
import { rememberedMethods } from '@/lib/merge-method';
import { pressed } from '@/lib/shortcut-bindings';

const MUTED = 'text-muted-foreground';

const chosen = (source?: DecompositionSource): DecompositionChoice => (source === undefined ? {} : { source: source.name, ...(source.column === undefined ? {} : { column: source.column }) });

interface Option { value: string; label: string }
const plain = (names: readonly string[]): Option[] => names.map((name) => ({ value: name, label: name }));

// #784: the hive's choice, at the suggested entry when the preview has one; no entry key = not chosen yet
const hiveChoice = ({ entry }: DecompositionHive): DecompositionChoice => ({ source: HIVE_SOURCE, ...(entry === undefined ? {} : { entry }) });

// #784, decisions 4 and 6: the hive first while the preview offers it (the screen's order); a recorded hive target offers nothing else, since
// local numbers are never read as issue numbers
const sourceNames = (preview: DecompositionPreview): string[] =>
  [...(preview.hive === undefined ? [] : [HIVE_SOURCE]), ...(preview.target === HIVE_SOURCE ? [] : preview.sources.map((s) => s.name))];

const sameEntry = (a: TaskEntry, b: TaskEntry): boolean => (a === null || b === null ? a === b : a.flow === b.flow && a.stage === b.stage);

// The choice on open (#784, decision 5): the last write's while the preview still offers its source; else the hive for a recorded hive
// target, a hive goal (preselected) or no GitHub source; else the first source, the goal's own (sourcesOf sorts it first), with its column
function openingChoice(preview: DecompositionPreview, last?: DecompositionChoice): DecompositionChoice {
  const { hive } = preview;
  // an entry the preview no longer offers (its flow edited since the last write) falls back to the suggested one, never a blank enabled picker
  if (last?.source === HIVE_SOURCE && hive !== undefined && last.entry !== undefined && !hive.entries.some((e) => sameEntry(e, last.entry ?? null))) return hiveChoice(hive);
  if (last?.source !== undefined && sourceNames(preview).includes(last.source)) return last;
  if (hive !== undefined && (preview.target === HIVE_SOURCE || hive.preselected === true || preview.sources.length === 0)) return hiveChoice(hive);
  return preview.target === HIVE_SOURCE ? {} : chosen(preview.sources[0]);
}

// entra em (#784, decision 9): sem fluxo, a flow, flow · stage, in the preview's order. A flow's first stage right after the flow is left out:
// the flow alone lands there. Values are the entries' indexes, never their labels, so a flow named with " · " cannot collide
function entryOptions(entries: readonly TaskEntry[]): Option[] {
  return entries.flatMap((entry, at): Option[] => {
    const value = String(at);
    if (entry === null) return [{ value, label: t('create.noFlow') }];
    if (entry.stage === undefined) return [{ value, label: entry.flow }];
    const before = entries[at - 1];
    const isFirstStage = before !== undefined && before !== null && before.flow === entry.flow && before.stage === undefined;
    return isFirstStage ? [] : [{ value, label: `${entry.flow} · ${entry.stage}` }];
  });
}

function entryValue(entries: readonly TaskEntry[], { entry }: DecompositionChoice): string | undefined {
  if (entry === undefined) return undefined;
  const at = entries.findIndex((e) => sameEntry(e, entry));
  return at < 0 ? undefined : String(at);
}

// One picker (#865): a label over a select of `options`
function Picker({ id, label, value, options, disabled = false, onChange }: { id: string; label: string; value?: string; options: readonly Option[]; disabled?: boolean; onChange(value: string): void }) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value ?? ''} disabled={disabled} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}

// The overlaps (#936): nodes touching the same files with no blocker between them. Muted: they never stop the write. The list scrolls on its
// own (#555) so a long one never pushes the confirm button off the screen
function Warnings({ warnings }: { warnings: DecompositionProblem[] }) {
  if (warnings.length === 0) return null;
  return (
    <div className={`flex flex-col gap-1 text-sm ${MUTED}`}>
      <p>{t('decomposition.warnings')}</p>
      <ul className="max-h-48 list-disc overflow-y-auto pl-5">
        {warnings.map((w) => <li key={`${w.line}:${w.message}`}>{t('decomposition.problem', { line: w.line, message: w.message })}</li>)}
      </ul>
    </div>
  );
}

// What will be written, or why nothing can be (#865): the problems with their lines, else the counts and the suggestions left out
function Summary({ preview, hive }: { preview: DecompositionPreview; hive?: DecompositionHive }) {
  if (preview.problems.length > 0) {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <p>{t('decomposition.problems')}</p>
        <ul className="list-disc pl-5 text-destructive">
          {preview.problems.map((p) => <li key={`${p.line}:${p.message}`}>{t('decomposition.problem', { line: p.line, message: p.message })}</li>)}
        </ul>
      </div>
    );
  }
  // #784: under the hive, the tasks the write creates (a GitHub goal's root task included)
  const written = hive === undefined ? tPlural('decomposition.issues', preview.issues, { n: preview.issues }) : tPlural('decomposition.tasks', hive.tasks, { n: hive.tasks });
  const counts = `${written}, ${tPlural('decomposition.blockers', preview.blockers, { n: preview.blockers })}`;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>{counts}</p>
      {preview.suggestions > 0 && <p className={MUTED}>{tPlural('decomposition.suggestions', preview.suggestions, { n: preview.suggestions })}</p>}
      <Warnings warnings={preview.warnings} />
    </div>
  );
}

// Where the issues go (#865), or why there is nowhere: a local goal whose workspace has no GitHub origin
function Repository({ repository }: { repository?: string }) {
  if (repository === undefined) return <p className="text-destructive text-sm">{t('decomposition.noRepository')}</p>;
  return <p className="text-sm"><span className={MUTED}>{`${t('decomposition.repository')} `}</span><span className="font-mono">{repository}</span></p>;
}

type DeliveryRow = NonNullable<DecompositionHive['delivery']>;

// Where the file is pushed (#936): the checkout's repository, branch and path, or why it cannot go; the user sees what is pushed before creating anything.
// A file the default branch already holds opens no PR (#1240). A file git ignores is pushed nowhere (#741): the row says it stays local, muted, since that is the workspace's choice and no error. #784: the
// hive's row may name no repository or branch, so the line joins what it has
function Delivery({ delivery, refusal }: { delivery?: DeliveryRow; refusal?: string }) {
  const where = delivery && [delivery.repository, delivery.branch, delivery.path].filter((part) => part !== undefined).join(' · ');
  const pushed = delivery && <p className="text-sm"><span className={MUTED}>{`${t('decomposition.delivery')} `}</span><span className="font-mono">{where}</span></p>;
  return (
    <>
      {delivery?.local === true ? <p className={`${MUTED} text-sm`}>{`${t('decomposition.local')} · ${delivery.path}`}</p> : pushed}
      {delivery?.onDefault === true && <p className={`${MUTED} text-sm`}>{t('decomposition.onDefault', { branch: delivery.branch ?? '' })}</p>}
      {refusal !== undefined && <p className="text-destructive text-sm">{refusal}</p>}
    </>
  );
}

// Where the write goes (#865, #936): the repository and the delivery; #784: under the hive no repository row, the hive's own delivery and why
// it cannot write (decision 10), so the top-level repository and refusal are never read there
function Target({ preview, hive }: { preview: DecompositionPreview; hive?: DecompositionHive }) {
  if (hive === undefined) return <><Repository repository={preview.repository} /><Delivery delivery={preview.delivery} refusal={preview.deliveryRefusal} /></>;
  return (
    <>
      <Delivery delivery={hive.delivery} refusal={hive.deliveryRefusal} />
      {hive.refusal !== undefined && <p className="text-destructive text-sm">{hive.refusal}</p>}
    </>
  );
}

// criar issues or criar tarefas (#865; #784, decision 11): no problem, then the chosen target's own needs. The top-level repository and
// deliveryRefusal are the GitHub target's, never read under the hive; a recorded hive target with the hive gone has no choice, so nothing
function isWritable(preview: DecompositionPreview, choice: DecompositionChoice): boolean {
  if (preview.problems.length > 0) return false;
  const { hive } = preview;
  if (choice.source === HIVE_SOURCE) return hive !== undefined && choice.entry !== undefined && hive.deliveryRefusal === undefined && hive.refusal === undefined;
  const source = preview.sources.find((s) => s.name === choice.source);
  return preview.repository !== undefined && preview.deliveryRefusal === undefined && source !== undefined && choice.column !== undefined;
}

// The source and its second picker (#865; #784: the hive first, with entra em in place of coluna), or why there is none. Both stay disabled
// while the write runs (#781); a recorded hive target locks the source on the hive (decision 6)
function Sources({ preview, choice, isRunning, onChoice }: { preview: DecompositionPreview; choice: DecompositionChoice; isRunning: boolean; onChoice(choice: DecompositionChoice): void }) {
  const names = sourceNames(preview);
  if (names.length === 0) return <p className="text-destructive text-sm">{t('decomposition.noSource')}</p>;
  const { hive } = preview;
  const source = preview.sources.find((s) => s.name === choice.source);
  const pick = (name: string): void => onChoice(name === HIVE_SOURCE && hive !== undefined ? hiveChoice(hive) : chosen(preview.sources.find((s) => s.name === name)));
  return (
    <div className="grid grid-cols-2 gap-2">
      <Picker id="decomposition-source" label={t('decomposition.source')} value={choice.source} options={plain(names)} disabled={isRunning || preview.target === HIVE_SOURCE} onChange={pick} />
      {choice.source === HIVE_SOURCE && hive !== undefined
        ? <Picker id="decomposition-entry" label={t('decomposition.entry')} value={entryValue(hive.entries, choice)} options={entryOptions(hive.entries)} disabled={isRunning} onChange={(at) => onChoice({ ...choice, entry: hive.entries[Number(at)] ?? null })} />
        : <Picker id="decomposition-column" label={t('decomposition.column')} value={choice.column} options={plain(source?.statuses ?? [])} disabled={isRunning} onChange={(column) => onChoice({ ...choice, column })} />}
    </div>
  );
}

// Whose words the dialog speaks (#784; #916): the chosen target's once the preview is read, before it the last recorded choice's, else neutral
type Words = 'issues' | 'tasks' | 'neutral';
const TITLE = { issues: 'decomposition.title', tasks: 'decomposition.titleHive', neutral: 'decomposition.titleNeutral' } as const;

function wordsOf(isRead: boolean, hive: DecompositionHive | undefined, last: DecompositionChoice | undefined): Words {
  if (hive !== undefined) return 'tasks';
  if (isRead) return 'issues';
  if (last?.source === undefined) return 'neutral';
  return last.source === HIVE_SOURCE ? 'tasks' : 'issues';
}

// #916: static bars where the description, the summary, the target and the two pickers go, so the dialog opens near its final height; no
// pulse, as the timeline's skeleton. The repository bar only for a GitHub target, as the loaded dialog has no repository row under the hive
const BAR = 'block h-2.5 rounded-[3px] bg-muted';
function LoadingSkeleton({ isHive }: { isHive: boolean }) {
  const line = (width: string) => <span className="flex h-5 items-center"><span className={BAR} style={{ width }} /></span>;
  const picker = <div className="flex flex-col gap-1">{line('40%')}<span className="block h-9 rounded-md bg-muted" /></div>;
  return (
    <div aria-hidden="true" data-testid="decomposition-skeleton" className="flex flex-col gap-3">
      {line('62%')}
      <div className="flex flex-col gap-1">{line('34%')}{line('26%')}</div>
      <div className="flex flex-col gap-1">{!isHive && line('48%')}{line('88%')}</div>
      <div className="grid grid-cols-2 gap-2">{picker}{picker}</div>
    </div>
  );
}

const closeWithEsc = (onClose: () => void) => (
  <Button type="button" variant="outline" onClick={onClose}>{t('base.close')}<span aria-hidden="true" className="text-xs tracking-widest opacity-60">esc</span></Button>
);

// #781: while the write runs, fechar replaces cancelar, since closing leaves the write going rather than cancelling it, and the primary is busy
// with no second press. esc is the key's own name, as SearchChrome's. #784: the hive's words under the hive. #916: a failed read leaves
// nothing to create, so only fechar; while the preview loads the primary is disabled and has no hint, since its key does nothing yet
interface FooterProps {
  isRunning: boolean; isRead: boolean; hasReadFailed: boolean; canWrite: boolean; words: Words; isMerge: boolean; phase: DialogMerge['phase'];
  isSent: boolean; hasPrs: boolean;
  onWrite(): void; onApprove(): void; onClose(): void;
}
function Footer({ isRunning, isRead, hasReadFailed, canWrite, words, isMerge, phase, isSent, hasPrs, onWrite, onApprove, onClose }: FooterProps) {
  // #1240: the merge goes on without the dialog. After a refusal, or once everything is created (#1352), the primary is the approval alone
  if (phase === 'refused' || phase === 'created') {
    const label = t(phase === 'refused' || hasPrs ? 'approval.approveMerge' : 'approval.approve');
    return <DialogFooter>{closeWithEsc(onClose)}<Button type="button" onClick={onApprove} disabled={isSent}>{isSent && <Spinner />}{label}{!isSent && <ButtonKeyHint id="confirm" />}</Button></DialogFooter>;
  }
  if (isRunning || phase === 'merging') {
    const busy = phase === 'merging' ? 'approval.merge.merging' : words === 'tasks' ? 'decomposition.creatingHive' : 'decomposition.creating';
    return <DialogFooter>{closeWithEsc(onClose)}<Button type="button" disabled><Spinner />{t(busy)}</Button></DialogFooter>;
  }
  if (hasReadFailed) return <DialogFooter>{closeWithEsc(onClose)}</DialogFooter>;
  return (
    <DialogFooter>
      <Button type="button" variant="outline" onClick={onClose}>{t('base.cancel')}</Button>
      <Button type="button" onClick={onWrite} disabled={!canWrite}>{createLabel(words, isMerge)}{isRead && <ButtonKeyHint id="confirm" />}</Button>
    </DialogFooter>
  );
}

// The one status region (#781), mounted from the open so a screen reader announces each change: the read while the preview loads (#916),
// the write's note while it runs; sr-only while empty, so it takes no row
function StatusLine({ isRunning, isLoading, isHive, isMerge, merging }: { isRunning: boolean; isLoading: boolean; isHive: boolean; isMerge: boolean; merging?: string }) {
  if (merging !== undefined) return <p role="status" className={`${MUTED} text-sm`}>{merging}</p>; // #1240
  if (isRunning) return <p role="status" className={`${MUTED} text-sm`}>{t(isMerge ? 'decomposition.runningMerge' : isHive ? 'decomposition.runningHive' : 'decomposition.running')}</p>;
  if (isLoading) return <p role="status" className={`${MUTED} flex items-center gap-2 text-sm`}><Spinner />{t('decomposition.reading')}</p>;
  return <p role="status" className="sr-only" />;
}

// The preview and the choice over it (#865), read once on open
function usePreview(activityId: string) {
  const [preview, setPreview] = useState<DecompositionPreview>();
  const [choice, setChoice] = useState<DecompositionChoice>({});
  const [readFailure, setReadFailure] = useState<string>();
  useEffect(() => {
    getJson<DecompositionPreview>(`/activities/${encodeURIComponent(activityId)}/decomposition`)
      .then((read) => { setPreview(read); setChoice(openingChoice(read, lastChoice(activityId))); }, (err: Error) => setReadFailure(err.message));
  }, [activityId]);
  return { preview, choice, setChoice, readFailure };
}

// #1240: what the stage merges over the chosen target's delivery, what the press sends, and where the merge is. The dialog closes by
// itself once the approval it began has ended
function useDialogMerge(activityId: string, state: State | undefined, write: DecompositionWrite, delivery: DeliveryRow | undefined) {
  const [wasCreated, setWasCreated] = useState(false); // #1352: a dialog that showed the tasks created closes when its task leaves the State
  const at = dialogMerge(state, activityId, { ...write, hasCreated: write.hasCreated === true || wasCreated });
  const rows = dialogMergeRows(state, at.task, delivery);
  const { isOver, phase } = at;
  useEffect(() => { if (phase !== 'idle') setWasCreated(true); }, [phase]);
  useEffect(() => { if (phase === 'created') readApprovalPrs(activityId).catch(() => undefined); }, [phase, activityId]); // the write may have pushed since the last read
  useEffect(() => { if (isOver) closeDecomposition(activityId); }, [isOver, activityId]);
  const asked = () => rows && { methods: rememberedMethods(mergeRepositories(rows)), heads: shownHeads(activityId, rows.urls) }; // at the press: the read may end after this render
  const approve = (): void => { if (state !== undefined && at.task !== undefined) approveTask(at.task, state, activityId); };
  return { at, rows, asked, approve, isSent: usePressed(activityId), hasPrs: (rows?.urls.length ?? 0) > 0 };
}

// The error under the dialog: the merge's refusal (#1240), else a failed read first (#916), since it is why nothing can be created, else the write's
function errorOf(refused: string | undefined, phase: DialogMerge['phase'], readFailure: string | undefined, writeFailure: string | undefined, isMergeRefusal: boolean): string | undefined {
  if (phase === 'merging') return undefined;
  if (phase === 'created') return isMergeRefusal ? writeFailure : undefined; // #1352: the file may be gone, and an older write's error is over
  if (phase === 'refused') return refused ?? writeFailure;
  return readFailure === undefined ? writeFailure : t('decomposition.readFailed', { error: readFailure });
}

/** The decomposition's confirm (#865): what the tree writes, or its problems with their lines; the target repository; the GitHub source
 * (the first preselected) and the Status column (the first stage's, suggested). criar issues is disabled while there is a problem, no
 * repository or no choice. #784: the hive too, offered first while the preview carries it, with its own words, rows and entra em. The write lives in the store (#781), so it outlives this dialog: reopened while it runs, the dialog shows it running.
 * A failure stays here with GitHub's words (a transient one shows its own copy, #702), and a second press resumes the write. */
function DecompositionDialog({ activityId, state }: { activityId: string; state?: State }) {
  const run = useDecompositionWrite(activityId);
  const { preview, choice, setChoice, readFailure } = usePreview(activityId);
  const hive = choice.source === HIVE_SOURCE ? preview?.hive : undefined; // #784: the hive chosen, and offered
  const { at, rows, asked, approve, isSent, hasPrs } = useDialogMerge(activityId, state, run, hive === undefined ? preview?.delivery : hive.delivery);
  const { phase } = at;
  const isIdle = phase === 'idle';
  const isRead = preview !== undefined;
  const isLoading = !isRead && readFailure === undefined && isIdle;
  // a running write's words come from its own choice until the preview loads (or when its read failed), so a hive write never reads issues
  const words = wordsOf(isRead, hive, lastChoice(activityId));
  const isHive = words === 'tasks';
  // #1240: the stage merges, and there is or will be a PR; before the preview says which, the stage's word is enough
  const isMerge = rows !== undefined && (phase === 'created' ? hasPrs : !isRead || !isIdle || rows.opens !== undefined || hasPrs);
  const created = preview && { n: hive === undefined ? preview.issues : hive.tasks, isHive };
  const isBusy = run.isRunning || phase === 'merging';
  const canWrite = preview !== undefined && !isBusy && isIdle && isWritable(preview, choice);
  const write = (): void => { void writeDecomposition(activityId, choice, isMerge ? asked() : undefined); };
  const close = (): void => closeDecomposition(activityId);
  const confirm = phase === 'refused' || phase === 'created' ? (isSent ? undefined : approve) : canWrite ? write : undefined;
  // the confirm shortcut, as every other dialog's (#585); only while the primary is enabled
  const onKeyDown = (e: KeyboardEvent): void => {
    if (confirm !== undefined && pressed(e.nativeEvent, 'confirm')) { e.preventDefault(); confirm(); }
  };
  const error = errorOf(refusedLine(at, created), phase, readFailure, run.error, run.hasCreated === true);
  const line = phase === 'merging' ? mergingLine(at, created) : phase === 'created' && error === undefined ? createdLine(created, hasPrs) : undefined;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent {...approvalMark(activityId)} aria-busy={isBusy || isLoading} onKeyDown={onKeyDown}>
        <DialogHeader>
          <DialogTitle>{isMerge && words !== 'neutral' ? t('decomposition.andMerge', { label: t(TITLE[words]) }) : t(TITLE[words])}</DialogTitle>
          <DialogDescription>{preview?.title ?? ''}</DialogDescription>
        </DialogHeader>
        {preview && <Summary preview={preview} hive={hive} />}
        {preview && <Target preview={preview} hive={hive} />}
        {preview && rows && isIdle && <MergeRow activityId={activityId} {...rows} />}
        {rows && phase === 'created' && <MergeRow activityId={activityId} urls={rows.urls} />}
        {preview && isIdle && <Sources preview={preview} choice={choice} isRunning={run.isRunning} onChoice={setChoice} />}
        <StatusLine isRunning={run.isRunning} isLoading={isLoading} isHive={isHive} isMerge={isMerge} merging={line} />
        {isLoading && <LoadingSkeleton isHive={isHive} />}
        {error && <p role="alert" className={`text-sm ${phase === 'refused' || phase === 'created' ? '' : 'text-destructive'}`}>{error}</p>}
        <Footer isRunning={run.isRunning} isRead={isRead} hasReadFailed={readFailure !== undefined} canWrite={canWrite} words={words} isMerge={isMerge} phase={phase} isSent={isSent} hasPrs={hasPrs} onWrite={write} onApprove={approve} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

/** The window's one decomposition dialog (#781), for the store's open activity: the approval's criar issues, the task menu's A and a toast's
 * reabrir all open it, so it shows with neither mount point on screen. Keyed by the activity, so another one's open mounts a fresh preview.
 * `state` tells whether the stage also merges, and how that goes (#1240). */
export function DecompositionHost({ state }: { state?: State }) {
  const activityId = useOpenDecomposition();
  if (activityId === undefined) return null;
  return <DecompositionDialog key={activityId} activityId={activityId} state={state} />;
}
