// The first-use tour (#657, #937, docs/agent/design/tour.hv.html): one card per step with "N of M", skip tour and the step's own button, beside
// the control the step points at (data-tour="<step>"), docked at the bottom right while that control is not on screen, centred for the tools
// and the telemetry steps. A step added after the tour was done shows alone, as "new in the tour", and a replay walks every step by hand. It blocks nothing: a step that advances by doing moves on as
// soon as its action happened. Its progress is the view state's tour key, which only a new home's boot starts. The design handoff of
// tour.hv.html is authoritative for this layout and placement.
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useState } from 'react';
import type { AgentAvailability, SettingsInfo, ToolAvailability } from '../../../types';
import type { TourProgress, TourStep } from '../../../view-state';
import { DevToolsCard } from '@/components/tour/DevToolsCard';
import { FlowStep } from '@/components/tour/FlowStep';
import { TelemetryStep } from '@/components/tour/TelemetryStep';
import { ToolsStep } from '@/components/tour/ToolsStep';
import { TourCard, TourFoot } from '@/components/tour/TourCard';
import { currentStep, FINISHED, modeOf, passed, picksFlow, reached, replayStep, stepsFor, TOUR_COPY, type TourFacts, type TourMode } from '@/components/tour/tour-steps';
import type { DevTools } from '@/hooks/use-dev-tools';
import type { Telemetry } from '@/hooks/use-telemetry';
import type { FlowPickState } from '@/hooks/use-flow-pick';
import { type MessageKey, t } from '@/i18n';
import { readTour, writeTour } from '@/lib/tour-state';

// ponytail: polls the anchor's box; a ResizeObserver per anchor if the card ever lags a control that moves
const ANCHOR_POLL_MS = 500;
const GAP_PX = 12;
const CARD_WIDTH_PX = 300;
const DOCKED: CSSProperties = { right: 24, bottom: 48 };
const CENTRED: CSSProperties = { left: '50%', top: '30%', transform: 'translateX(-50%)' };

interface TourProps {
  info: SettingsInfo; // #368: the flow step drafts the config from it
  facts: TourFacts; agents: readonly AgentAvailability[]; tools: readonly ToolAvailability[]; onChecked(): Promise<unknown>;
  devTools: DevTools; telemetry: Telemetry;
  replay?: TourStep; // the replay's step while one runs (#937): App's, since this unmounts under Settings
  flowPick?: RefObject<FlowPickState | undefined>; // #368: what the flow step holds; App's, for the same reason
  onReplay?(step: TourStep | undefined): void; // where the replay goes next; undefined ends it
  onShown?(): void; // a step is on screen: no tip in the same opening (#937)
  children?: ReactNode; // what shows while no step does
}

// The box of the step's control while it is in the DOM; re-read on resize and every ANCHOR_POLL_MS, since a view switch moves it
function useAnchor(step: TourStep | undefined): DOMRect | undefined {
  const [rect, setRect] = useState<DOMRect>();
  useEffect(() => {
    if (step === undefined || step === 'tools' || step === 'devtools' || step === 'telemetry') return undefined;
    const measure = (): void => {
      const anchor = document.querySelector(`[data-tour="${step}"]`);
      // #368: a view that is not on screen keeps its controls in the DOM, hidden: their box is empty, at the window's corner
      setRect(anchor?.checkVisibility?.() === false ? undefined : anchor?.getBoundingClientRect());
    };
    measure();
    const timer = setInterval(measure, ANCHOR_POLL_MS);
    window.addEventListener('resize', measure);
    return () => { clearInterval(timer); window.removeEventListener('resize', measure); setRect(undefined); };
  }, [step]);
  return rect;
}

// A replay is on no view in particular, so a step whose control is not there sits in the middle, not by a control the user would look for
function placeOf(step: TourStep, rect: DOMRect | undefined, mode: TourMode, facts: TourFacts): CSSProperties {
  if (step === 'tools' || step === 'telemetry' || (rect === undefined && mode === 'replay')) return CENTRED;
  if (step === 'start' && facts.sources === 0) return CENTRED; // #368: with no source there is no task to start, so no control to look for
  if (rect === undefined) return DOCKED;
  return { left: Math.min(rect.right + GAP_PX, window.innerWidth - CARD_WIDTH_PX - GAP_PX), top: Math.max(rect.top, GAP_PX) };
}

// A replay's steps all move on by hand, with the one label; the last keeps its own, since it ends the tour
function nextLabel(step: TourStep, mode: TourMode): MessageKey | undefined {
  if (mode === 'new') return 'tour.new.done';
  return mode === 'replay' && step !== 'automation' ? 'tour.next' : TOUR_COPY[step].next;
}

// The tour's state: the step shown, out of which, and how it moves
function useTour({ facts, devTools, telemetry, replay, onReplay }: Pick<TourProps, 'facts' | 'devTools' | 'telemetry' | 'replay' | 'onReplay'>) {
  const [progress, setProgress] = useState(readTour);
  const mode = replay === undefined ? modeOf(progress) : 'replay';
  const status = telemetry.info?.status;
  const steps = devTools.known === undefined || status === undefined ? [] : stepsFor(devTools.known, status, mode); // none before the first answers: the count would change under the user
  const step = replay === undefined ? currentStep(progress, steps, { ...facts, isTelemetryAnswered: status?.state !== 'pending' && !telemetry.isUnsaved }) : replayStep(replay, steps);
  const save = (next: TourProgress): void => { writeTour(next); setProgress(next); };
  // a step done by doing is written as passed, so the next launch opens where the user is
  useEffect(() => {
    if (step === undefined || mode !== 'first') return;
    const next = reached(progress, step);
    if (next.seen.length === progress.seen.length) return;
    writeTour(next);
    setProgress(next);
  }, [step, mode, progress]);
  const finish = (): void => { save(FINISHED); onReplay?.(undefined); };
  const next = (): void => {
    if (step === undefined) return;
    const following = steps[steps.indexOf(step) + 1];
    if (mode !== 'replay') save(passed(progress, step));
    else if (following === undefined) finish();
    else onReplay?.(following);
  };
  return { step, steps, mode, finish, next };
}

export function Tour({ info, agents, tools, onChecked, onShown, children, flowPick, ...tour }: TourProps) {
  const { devTools, telemetry, facts } = tour;
  const { step, steps, mode, finish, next } = useTour(tour);
  const rect = useAnchor(step);
  const isShown = step !== undefined;
  useEffect(() => { if (isShown) onShown?.(); }, [isShown, onShown]);
  if (step === undefined) return children;
  const copy = TOUR_COPY[step];
  const label = mode === 'new' ? t('tour.new') : t('tour.step', { n: steps.indexOf(step) + 1, total: steps.length });
  const style = placeOf(step, rect, mode, facts);
  if (step === 'flow' && picksFlow(facts, mode)) return <FlowStep info={info} kept={flowPick} label={label} style={style} onSaved={onChecked} onSkip={finish} onNext={next} />;
  const nextKey = nextLabel(step, mode);
  const foot = <TourFoot label={label} skip={mode === 'new' ? undefined : t(copy.skip ?? 'tour.skip')} next={nextKey && t(nextKey)} onSkip={finish} onNext={next} />;
  if (step === 'devtools') return devTools.known?.supported ? <DevToolsCard info={devTools.known} refresh={devTools.refresh} foot={foot} /> : null;
  if (step === 'tools') return <ToolsStep label={label} style={style} foot={foot} agents={agents} tools={tools} onChecked={onChecked} />;
  return (
    <TourCard label={label} style={style} title={t(copy.title)} texts={copy.text.map((key) => t(key, { stage: facts.firstStage }))} foot={foot}>
      {step === 'telemetry' && <TelemetryStep telemetry={telemetry} isReplay={mode === 'replay'} />}
    </TourCard>
  );
}
