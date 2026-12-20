import { ArrowUpRightIcon, ChevronRightIcon, CircleAlertIcon } from 'lucide-react';
import { useEffect } from 'react';
import { EntryList } from '@/components/settings/EntryList';
import { REFUSAL } from '@/components/settings/FlowRow';
import type { BlockProps } from '@/components/settings/StageBlocks';
import { StageCi } from '@/components/settings/StageCi';
import { StageOnApprove } from '@/components/settings/StageOnApprove';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { type MessageKey, t, tPlural } from '@/i18n';
import { triggerLabel } from '@/lib/flow-labels';
import type { FlowsDraft } from '@/lib/settings-flows';
import { settingAnchor } from '@/lib/settings-search';
import type { StageDraft } from '@/lib/settings-stages';
import { CONDITION_TRIGGER, isCrossFlow, stageNameIn, type TransitionDraft } from '@/lib/settings-transitions';
import { exitOf, withCondition } from '@/lib/settings-wait';
import { isAutomatic } from '../../../transitions';
import { END, type Trigger, WAIT_CONDITIONS, type WaitCondition } from '../../../types';

// A wait stage's executa block (#1187, settings.hv.html's condições): a row per condition with what it leads to, then the passou row. Colour only
// for what stops the save (destructive) and the one warning (waiting).

/** What the list needs of the stage's transitions. returned: the trigger of the transition just removed in its editor, whose row takes the focus back. */
export interface WaitExits {
  comb: FlowsDraft; returned?: Trigger;
  onSelect(id: string): void;
  onAdd(trigger: Trigger, isOpened: boolean): void; // isOpened: whether the new transition's editor opens
}
type WaitProps = BlockProps & { exits: WaitExits; isSaveRefused?: boolean /* the last save was refused: an empty check list says why */ };

const HINT: Record<WaitCondition, { on: MessageKey; off: MessageKey }> = {
  approval: { on: 'settings.stages.wait.approval.hint', off: 'settings.stages.wait.approval.off' },
  ci: { on: 'settings.stages.wait.ci.hint', off: 'settings.stages.wait.ci.off' },
  reviews: { on: 'settings.stages.wait.reviews.hint', off: 'settings.stages.wait.reviews.off' },
  merge: { on: 'settings.stages.wait.merge.hint', off: 'settings.stages.wait.merge.off' },
};
const ARROW = { on: '→', back: '↩', self: '↺', flow: undefined } as const; // flow: an icon, as the chart's crossing pills
type Way = keyof typeof ARROW;

const switchId = (id: string, condition: WaitCondition): string => `${id}-condition-${condition}`;
const addId = (id: string): string => `${id}-condition-passed`;

// Which way a transition goes, by its target's place in the flow
function wayOf(d: TransitionDraft, { stages }: FlowsDraft): Way {
  if (d.to === d.from) return 'self';
  if (isCrossFlow(d, stages)) return 'flow';
  const at = (id: string): number => stages.findIndex((s) => s.id === id);
  return d.to !== END && at(d.to) < at(d.from) ? 'back' : 'on';
}

// What a transition's button says: the trigger, the arrow, the target and the tries; the arrow in words for a screen reader
function exitText(d: TransitionDraft, stage: StageDraft, comb: FlowsDraft): { trigger: string; way: Way; target: string; tries?: string; name: string } {
  const [trigger, way, target, n] = [triggerLabel(d.when), wayOf(d, comb), stageNameIn(comb.stages, comb.flows, d.to, stage.flow), isAutomatic(d.when) ? d.maxTries.trim() : '']; // tries typed before the trigger changed are never saved
  const tries = n === '' ? undefined : tPlural('settings.stages.wait.tries', Number(n), { n });
  return { trigger, way, target, tries, name: `${trigger} ${t(`settings.stages.wait.way.${way}`)} ${target}${tries === undefined ? '' : `, ${tries}`}` };
}

const Arrow = ({ way }: { way: Way }) => (way === 'flow' ? <ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0" /> : <span aria-hidden="true">{ARROW[way]}</span>);

function OutChip({ d, stage, comb, isLeft, onSelect }: { d: TransitionDraft; stage: StageDraft; comb: FlowsDraft; isLeft: boolean; onSelect(id: string): void }) {
  const { trigger, way, target, tries, name } = exitText(d, stage, comb);
  return (
    <button
      type="button" aria-label={name} onClick={() => onSelect(d.id)}
      className={`inline-flex h-7 max-w-full items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-[13px] text-muted-foreground outline-offset-2 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${isLeft ? 'border-destructive' : ''}`}
    >
      <span>{trigger}</span><Arrow way={way} /><span title={target} className="max-w-48 truncate text-foreground">{target}</span>
      {tries !== undefined && <Badge variant="outline">{tries}</Badge>}
    </button>
  );
}

function AddExit({ id, trigger, onAdd }: { id?: string; trigger: Trigger; onAdd(): void }) {
  const label = t('settings.transitions.add');
  return <Button id={id} type="button" variant="ghost" size="xs" aria-label={`${label}: ${triggerLabel(trigger)}`} onClick={onAdd}>{label}</Button>;
}

// A condition that is on and leads nowhere: a negative outcome stops the task, a merge only counts for passou
function NoExit({ id, condition, onAdd }: { id: string; condition: WaitCondition; onAdd: WaitExits['onAdd'] }) {
  const trigger = CONDITION_TRIGGER[condition];
  const addMerged = (): void => {
    onAdd(trigger, false);
    document.getElementById(switchId(id, condition))?.focus(); // the button goes with the click; the list stays open
  };
  return (
    <>
      <span className="text-muted-foreground text-xs">{condition === 'merge' ? t('settings.stages.wait.merge.counts') : t('settings.stages.wait.stops', { trigger: triggerLabel(trigger) })}</span>
      {condition === 'merge' ? <Button type="button" variant="ghost" size="xs" onClick={addMerged}>{t('settings.stages.wait.merge.add')}</Button> : <AddExit trigger={trigger} onAdd={() => onAdd(trigger, true)} />}
    </>
  );
}

// The options of a condition that has some: what approving does (#1240), the CI's, and the repositories the reviews leave out
function Options({ id, stage, condition, isSaveRefused, onUpdate }: Omit<WaitProps, 'exits'> & { condition: WaitCondition }) {
  if (condition === 'ci') return <div className="col-span-full col-start-2 mt-2"><StageCi id={id} stage={stage} isRefused={isSaveRefused} onUpdate={onUpdate} /></div>;
  if (condition === 'approval') return <StageOnApprove id={id} stage={stage} onUpdate={onUpdate} className="col-span-full col-start-2 mt-2" />;
  if (condition !== 'reviews') return null;
  return (
    <EntryList
      id={`${id}-reviewsExcept`} kind="repository" className="col-span-full col-start-2 mt-2" label={t('settings.stages.wait.except')} hint={t('settings.stages.wait.except.hint')}
      placeholder={t('settings.stages.wait.except.placeholder')} entries={{ list: stage.reviewsExcept, refused: stage.refusedRepository }}
      onChange={({ list, refused }) => onUpdate({ reviewsExcept: list, refusedRepository: refused })}
    />
  );
}

function ConditionRow({ id, stage, condition, exits, isSaveRefused, onUpdate }: WaitProps & { condition: WaitCondition }) {
  const isOn = stage.conditions.includes(condition);
  const exit = exitOf(stage, condition, exits.comb.transitions);
  const isLeft = !isOn && exit !== undefined; // its transition is still there, so the save is refused
  const isLoop = isOn && condition === 'approval' && exit?.to === stage.id;
  const name = t(`wait.cond.${condition}`);
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-3 py-2.5 @max-[600px]:grid-cols-[auto_minmax(0,1fr)]">
      <Switch id={switchId(id, condition)} aria-label={name} checked={isOn} onCheckedChange={(on) => onUpdate({ conditions: withCondition(stage.conditions, condition, on) })} />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium text-sm">{name}</span>
        <p className="text-muted-foreground text-xs">{t(HINT[condition][isOn ? 'on' : 'off'])}</p>
      </div>
      <div className="flex min-w-0 items-center gap-2 @max-[600px]:col-start-2 @max-[600px]:flex-wrap">
        {exit !== undefined && <OutChip d={exit} stage={stage} comb={exits.comb} isLeft={isLeft} onSelect={exits.onSelect} />}
        {isOn && exit === undefined && <NoExit id={id} condition={condition} onAdd={exits.onAdd} />}
      </div>
      {isLoop && <p role="status" className="col-span-full col-start-2 flex items-start gap-1.5 text-waiting text-xs"><CircleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />{t('settings.stages.wait.loop')}</p>}
      {isLeft && (
        <p role="alert" className={`col-span-full col-start-2 ${REFUSAL}`}>
          {t('settings.stages.wait.left', { trigger: triggerLabel(exit.when) })} · <button type="button" className="underline underline-offset-2" onClick={() => exits.onSelect(exit.id)}>{t('settings.stages.wait.left.open')}</button>
        </p>
      )}
      {isOn && <Options id={id} stage={stage} condition={condition} isSaveRefused={isSaveRefused} onUpdate={onUpdate} />}
    </div>
  );
}

// passou: what every checked condition together leads to
function PassedRow({ id, stage, exits }: Omit<WaitProps, 'onUpdate' | 'isSaveRefused'>) {
  const exit = exits.comb.transitions.find((d) => d.from === stage.id && d.when === 'passed');
  const hint = <span className="text-muted-foreground text-xs">{t('settings.stages.wait.passed.hint')}</span>;
  if (exit === undefined) {
    return (
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
        <span>{triggerLabel('passed')}</span>{hint}
        <span className="ml-auto text-muted-foreground text-xs">{t('settings.stages.wait.passed.stops')}</span>
        <AddExit id={addId(id)} trigger="passed" onAdd={() => exits.onAdd('passed', true)} />
      </div>
    );
  }
  const { trigger, way, target, tries, name } = exitText(exit, stage, exits.comb);
  return (
    <button type="button" aria-label={name} onClick={() => exits.onSelect(exit.id)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent">
      <span>{trigger}</span><Arrow way={way} /><span title={target} className="max-w-48 truncate">{target}</span>{tries !== undefined && <Badge variant="outline">{tries}</Badge>}{hint}
      <ChevronRightIcon aria-hidden="true" className="ml-auto size-4 text-muted-foreground" />
    </button>
  );
}

/** The conditions a wait stage checks, in WAIT_CONDITIONS order, and where each one leads (#1187). */
export function StageWait({ id, stage, exits, isSaveRefused, onUpdate }: WaitProps) {
  const isEmpty = stage.conditions.length === 0;
  const { returned } = exits;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the list comes back from the editor of the transition that was removed
  useEffect(() => {
    const condition = WAIT_CONDITIONS.find((c) => CONDITION_TRIGGER[c] === returned);
    if (returned !== undefined) document.getElementById(condition === undefined ? addId(id) : switchId(id, condition))?.focus();
  }, []);
  return (
    <div id={settingAnchor('settings.stages.conditions', stage.id)} className="@container flex flex-col gap-1">
      <span id={`${id}-conditions`} className="font-medium text-sm leading-none">{t('settings.stages.conditions')}</span>
      {/* biome-ignore lint/a11y/useSemanticElements: a labelled group of switches; a fieldset's legend cannot sit outside the border as drawn */}
      <div role="group" aria-labelledby={`${id}-conditions`} aria-describedby={isEmpty ? `${id}-conditions-empty` : undefined} className={`divide-y rounded-md border ${isEmpty ? 'border-destructive' : ''}`}>
        {WAIT_CONDITIONS.map((c) => <ConditionRow key={c} id={id} stage={stage} condition={c} exits={exits} isSaveRefused={isSaveRefused} onUpdate={onUpdate} />)}
        <PassedRow id={id} stage={stage} exits={exits} />
      </div>
      {isEmpty && <p id={`${id}-conditions-empty`} role="alert" className={REFUSAL}>{t('settings.stages.wait.empty')}</p>}
    </div>
  );
}
