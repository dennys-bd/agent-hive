// The first-use tour (#657, #937, docs/agent/design/tour.hv.html): one card per step with "N of M", skip tour and the step's own button, beside
// the control the step points at (data-tour="<step>"), docked at the bottom right while that control is not on screen, centred for the tools
// step. A step added after the tour was done shows alone, as "new in the tour". It blocks nothing: a step that advances by doing moves on as
// soon as its action happened. Its progress is the view state's tour key, which only a new home's boot starts. The design handoff of
// tour.hv.html is authoritative for this layout and placement.
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import type { AgentAvailability, ToolAvailability } from '../../../types';
import type { TourProgress, TourStep } from '../../../view-state';
import { Button } from '@/components/ui/button';
import { DevToolsCard } from '@/components/tour/DevToolsCard';
import { ToolsStep } from '@/components/tour/ToolsStep';
import { currentStep, FINISHED, modeOf, passed, reached, stepsFor, TOUR_COPY, type TourFacts } from '@/components/tour/tour-steps';
import type { DevTools } from '@/hooks/use-dev-tools';
import { t } from '@/i18n';
import { readTour, writeTour } from '@/lib/tour-state';

// ponytail: polls the anchor's box; a ResizeObserver per anchor if the card ever lags a control that moves
const ANCHOR_POLL_MS = 500;
const GAP_PX = 12;
const CARD_WIDTH_PX = 300;
const DOCKED: CSSProperties = { right: 24, bottom: 48 };
const CENTRED: CSSProperties = { left: '50%', top: '30%', transform: 'translateX(-50%)' };

interface TourProps {
  facts: TourFacts; agents: readonly AgentAvailability[]; tools: readonly ToolAvailability[]; onChecked(): Promise<unknown>;
  devTools: DevTools;
  onShown?(): void; // a step is on screen: no tip in the same opening (#937)
  children?: ReactNode; // what shows while no step does
}

// The box of the step's control while it is in the DOM; re-read on resize and every ANCHOR_POLL_MS, since a view switch moves it
function useAnchor(step: TourStep | undefined): DOMRect | undefined {
  const [rect, setRect] = useState<DOMRect>();
  useEffect(() => {
    if (step === undefined || step === 'tools' || step === 'devtools') return undefined;
    const measure = (): void => setRect(document.querySelector(`[data-tour="${step}"]`)?.getBoundingClientRect());
    measure();
    const timer = setInterval(measure, ANCHOR_POLL_MS);
    window.addEventListener('resize', measure);
    return () => { clearInterval(timer); window.removeEventListener('resize', measure); setRect(undefined); };
  }, [step]);
  return rect;
}

function placeOf(step: TourStep, rect: DOMRect | undefined): CSSProperties {
  if (step === 'tools') return CENTRED;
  if (rect === undefined) return DOCKED;
  return { left: Math.min(rect.right + GAP_PX, window.innerWidth - CARD_WIDTH_PX - GAP_PX), top: Math.max(rect.top, GAP_PX) };
}

interface TourFootProps { step: TourStep; label: string; isNew: boolean; onSkip(): void; onNext(): void }

function TourFoot({ step, label, isNew, onSkip, onNext }: TourFootProps) {
  const copy = TOUR_COPY[step];
  const next = isNew ? 'tour.new.done' : copy.next;
  return (
    <div className="flex items-center gap-2.5 pt-0.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex-1" />
      {!isNew && <Button type="button" size="xs" variant="ghost" onClick={onSkip}>{t(copy.skip ?? 'tour.skip')}</Button>}
      {next && <Button type="button" size="xs" onClick={onNext}>{t(next)}</Button>}
    </div>
  );
}

// The tour's state: the step shown, out of which, and how it moves
function useTour(facts: TourFacts, devTools: DevTools) {
  const [progress, setProgress] = useState(readTour);
  const mode = modeOf(progress);
  const steps = devTools.known === undefined ? [] : stepsFor(devTools.known, mode); // none before the first answer: the count would change under the user
  const step = currentStep(progress, steps, facts);
  const save = (next: TourProgress): void => { writeTour(next); setProgress(next); };
  // a step done by doing is written as passed, so the next launch opens where the user is
  useEffect(() => {
    if (step === undefined || progress.done) return;
    const next = reached(progress, step);
    if (next.seen.length === progress.seen.length) return;
    writeTour(next);
    setProgress(next);
  }, [step, progress]);
  return { step, steps, mode, skip: () => save(FINISHED), next: () => { if (step !== undefined) save(passed(progress, step)); } };
}

export function Tour({ facts, agents, tools, onChecked, devTools, onShown, children }: TourProps) {
  const { step, steps, mode, skip, next } = useTour(facts, devTools);
  const rect = useAnchor(step);
  const isShown = step !== undefined;
  useEffect(() => { if (isShown) onShown?.(); }, [isShown, onShown]);
  if (step === undefined) return children;
  const copy = TOUR_COPY[step];
  const isNew = mode === 'new';
  const label = isNew ? t('tour.new') : t('tour.step', { n: steps.indexOf(step) + 1, total: steps.length });
  const foot = <TourFoot step={step} label={label} isNew={isNew} onSkip={skip} onNext={next} />;
  if (step === 'devtools') return devTools.known?.supported ? <DevToolsCard info={devTools.known} refresh={devTools.refresh} foot={foot} /> : null;
  return (
    <div role="dialog" aria-modal="false" aria-label={label} style={placeOf(step, rect)} className="fixed z-50 flex w-[300px] flex-col gap-2 rounded-lg border border-ring bg-popover p-3.5 text-[13px] shadow-lg">
      <b className="font-semibold text-sm">{t(copy.title)}</b>
      {copy.text.map((key) => <p key={key} className="text-muted-foreground">{t(key)}</p>)}
      {step === 'tools' && <ToolsStep agents={agents} tools={tools} onChecked={onChecked} />}
      {foot}
    </div>
  );
}
