import { type ReactNode, useEffect, useState } from 'react';
import type { AgentProps } from '@/components/settings/StageBlocks';
import { type ChartSelection, StageChart } from '@/components/settings/StageChart';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { StageDetail } from '@/components/settings/StageDetail';
import { TransitionEditor } from '@/components/settings/TransitionEditor';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import type { FlowsDraft } from '@/lib/settings-flows';
import { emptyStage, type StageDraft, type StageSource } from '@/lib/settings-stages';
import { emptyTransition, type TransitionDraft, withMainExit, withoutStage } from '@/lib/settings-transitions';
import type { Command, Trigger } from '../../../types';

export type { StageSource } from '@/lib/settings-stages'; // #1086: the lib builds the rows, the hive source's included

/** A transition a refused save points at (#918); n changes on every refusal, so the same one is selected again after the user moved away. */
export interface TransitionFocus { transition: string; n: number }

/** A stage the Settings search opens (#689); n changes on every pick, so the same stage is selected again after the user moved away. */
export interface StageFocus { id: string; n: number }

interface Flow { stages: StageDraft[]; transitions: TransitionDraft[] }
interface StageEditorProps extends AgentProps, Flow { comb: FlowsDraft; /* #691: every flow's stages and transitions, for another flow's names and arrows */ flow: string; /* #565: the open flow's draft id, which + etapa gives the new stage */ sources: StageSource[]; commands: Command[]; workspaces: string[]; focus?: TransitionFocus; isSaveRefused?: boolean; /* #1187 */ stage?: StageFocus; flowRow?: ReactNode /* #565: the flow row, the card's first row as the design draws it */; clashOf?(id: string): string | undefined; onChange(next: Flow): void }

// + etapa and + transição in the card's header (#887, 6b); + transição needs a stage to leave from
function StageActions({ onAddStage, onAddTransition, canAddTransition }: { onAddStage(): void; onAddTransition(): void; canAddTransition: boolean }) {
  return (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={onAddStage}>{t('settings.stages.add')}</Button>
      <Button type="button" variant="ghost" size="sm" onClick={onAddTransition} disabled={!canAddTransition}>{t('settings.transitions.add')}</Button>
    </>
  );
}

// The stage whose saídas opened the selected transition (#887); one gone since (a reverted draft) gives no way back
const backOf = (selection: ChartSelection, stages: readonly StageDraft[]): StageDraft | undefined =>
  (selection.kind === 'transition' && selection.back !== undefined ? stages.find((s) => s.id === selection.back) : undefined);

// A stage's patch (#918, #1187): when approval or the action moves its main exit, the arrows follow in the same change, so a revert undoes both
function patched({ stages, transitions }: Flow, index: number, patch: Partial<StageDraft>): Flow {
  const after = { ...stages[index], ...patch };
  return { stages: stages.map((s, j) => (j === index ? after : s)), transitions: withMainExit(transitions, stages[index], after) };
}

// The chart's selection (#134). A refused save's focus (#918) selects its transition when the id is still in the list
function useSelection(stages: readonly StageDraft[], transitions: readonly TransitionDraft[], focus?: TransitionFocus, stage?: StageFocus): [ChartSelection, (next: ChartSelection) => void] {
  const [selection, setSelection] = useState<ChartSelection>({ kind: 'stage', id: stage?.id ?? stages[0]?.id ?? '' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on n alone: a new refusal moves the selection, an edit of the list does not
  useEffect(() => {
    if (focus !== undefined && transitions.some((d) => d.id === focus.transition)) setSelection({ kind: 'transition', id: focus.transition });
  }, [focus?.n]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on n alone: a new pick moves the selection, an edit of the list does not
  useEffect(() => {
    if (stage !== undefined && stages.some((s) => s.id === stage.id)) setSelection({ kind: 'stage', id: stage.id });
  }, [stage?.n]);
  return [selection, setSelection];
}

interface Edits extends Flow, Pick<StageEditorProps, 'flow' | 'defaultAgent' | 'onChange'> { index: number; select(next: ChartSelection): void }
// What the editor does to the flow's lists, and where each edit leaves the selection
function editsOf({ flow, stages, transitions, index, defaultAgent, onChange, select }: Edits) {
  const stage = stages[index];
  const setStages = (next: StageDraft[]): void => onChange({ stages: next, transitions });
  const setTransitions = (next: TransitionDraft[]): void => onChange({ stages, transitions: next });
  const move = (to: number): void => {
    if (to < 0 || to >= stages.length) return;
    setStages(stages.map((s, j) => (j === index ? stages[to] : j === to ? stages[index] : s))); // the id travels with the stage, so the selection and its arrows follow it
  };
  const removeStage = (): void => {
    const next = stages.filter((_, j) => j !== index);
    onChange({ stages: next, transitions: withoutStage(transitions, stage.id) });
    select({ kind: 'stage', id: next[Math.min(index, next.length - 1)]?.id ?? '' });
  };
  const addStage = (): void => {
    const added = emptyStage(flow, defaultAgent);
    setStages([...stages, added]);
    select({ kind: 'stage', id: added.id });
  };
  // #1187: a wait's row adds its own trigger's, with the way back to the stage; + mergeado leaves the list open
  const addTransition = (trigger?: Trigger, isOpened = true): void => {
    if (stage === undefined) return;
    const added = emptyTransition(stage, stages, trigger);
    setTransitions([...transitions, added]);
    if (isOpened) select({ kind: 'transition', id: added.id, ...(trigger === undefined ? {} : { back: stage.id }) });
  };
  // the edit also ends the focus a removed transition gave back (#1187), so a list drawn later does not take it again
  const updateStage = (patch: Partial<StageDraft>): void => {
    onChange(patched({ stages, transitions }, index, patch));
    select({ kind: 'stage', id: stage.id });
  };
  return { setTransitions, move, removeStage, addStage, addTransition, updateStage };
}

// #691: the crossing pills' line, only where another flow exists, as the design's multiplos-fluxos tweak draws it
const legendOf = ({ flows }: FlowsDraft): string =>
  (flows.length > 1 ? `${t('settings.transitions.legend')} · ${t('settings.transitions.legend.flows')}` : t('settings.transitions.legend'));

/** Settings › fluxo's etapas card (#134, 6b; its own card since #887): + etapa and + transição in the header, the load hint, the chart, its
 * legend, then the selected stage's or transition's editor. Every update is immutable; the selection is local, and a stale id (a reverted draft)
 * reads as the first stage. A refused save's focus selects its transition (#918). */
export function StageEditor({ flow, comb, stages, transitions, sources, commands, workspaces, agents, defaultAgent, launchOptions, focus, isSaveRefused, stage: picked, flowRow, clashOf, onChange }: StageEditorProps) {
  const [selection, setSelection] = useSelection(stages, transitions, focus, picked);
  const transition = selection.kind === 'transition' ? transitions.find((d) => d.id === selection.id) : undefined;
  const index = Math.max(0, stages.findIndex((s) => s.id === (selection.kind === 'stage' ? selection.id : transition?.from)));
  const stage = stages[index];
  const back = backOf(selection, stages);
  const { setTransitions, move, removeStage, addStage, addTransition, updateStage } = editsOf({ flow, stages, transitions, index, defaultAgent, onChange, select: setSelection });
  return (
    <SettingsGroup title="settings.stages" hint="settings.transitions.hint" action={<StageActions onAddStage={addStage} onAddTransition={() => addTransition()} canAddTransition={stage !== undefined} />}>
      {flowRow}
      {sources.some((b) => b.type !== 'hive') && <p className="text-muted-foreground text-xs">{t('settings.stages.loadHint')}</p>}
      <StageChart flow={flow} comb={comb} stages={stages} transitions={transitions} selection={transition ? selection : { kind: 'stage', id: stage?.id ?? '' }} defaultAgent={defaultAgent} onSelect={setSelection} />
      <p className="text-muted-foreground text-xs">{legendOf(comb)}</p>
      {transition && (
        <TransitionEditor
          key={transition.id} transition={transition} stages={stages} comb={comb} sources={sources}
          backTo={back && (back.name.trim() || t('settings.stages.unnamed'))} onBack={() => setSelection({ kind: 'stage', id: back?.id ?? transition.from })}
          onUpdate={(patch) => setTransitions(transitions.map((d) => (d.id === transition.id ? { ...d, ...patch } : d)))}
          onRemove={() => { setTransitions(transitions.filter((d) => d.id !== transition.id)); setSelection({ kind: 'stage', id: transition.from, returned: transition.when }); }}
        />
      )}
      {!transition && stage && (
        <StageDetail
          key={stage.id} comb={comb} stage={stage} index={index} total={stages.length} stages={stages} transitions={transitions} sources={sources} commands={commands} workspaces={workspaces}
          agents={agents} defaultAgent={defaultAgent} launchOptions={launchOptions} clash={clashOf?.(stage.id)} onUpdate={updateStage} onMove={move} onRemove={removeStage}
          isSaveRefused={isSaveRefused} returned={selection.kind === 'stage' && selection.id === stage.id ? selection.returned : undefined}
          onSelectTransition={(id) => setSelection({ kind: 'transition', id, back: stage.id })} onAddTransition={addTransition}
        />
      )}
    </SettingsGroup>
  );
}
