// The first-use tour (#657, docs/agent/design/tour.hv.html): one card per step with "N of 7", skip tour and the step's own button, beside the
// control the step points at (data-tour="<step>"), docked at the bottom right while that control is not on screen, centred for the tools
// step. It blocks nothing: a step that advances by doing moves on as soon as its action happened. Its progress is the view state's tour key,
// which only a new home's boot starts. The design handoff of tour.hv.html is authoritative for this layout and placement.
import { type CSSProperties, useEffect, useState } from 'react';
import type { AgentAvailability, ToolAvailability } from '../../../types';
import { TOUR_STEPS, type TourStep } from '../../../view-state';
import { Button } from '@/components/ui/button';
import { ToolsStep } from '@/components/tour/ToolsStep';
import { advancedStep, nextStep, TOUR_COPY, type TourFacts } from '@/components/tour/tour-steps';
import { t } from '@/i18n';
import { readTourStep, type TourState, writeTour } from '@/lib/tour-state';

// ponytail: polls the anchor's box; a ResizeObserver per anchor if the card ever lags a control that moves
const ANCHOR_POLL_MS = 500;
const GAP_PX = 12;
const CARD_WIDTH_PX = 300;
const DOCKED: CSSProperties = { right: 24, bottom: 48 };
const CENTRED: CSSProperties = { left: '50%', top: '30%', transform: 'translateX(-50%)' };

interface TourProps { facts: TourFacts; agents: readonly AgentAvailability[]; tools: readonly ToolAvailability[]; onChecked(): Promise<unknown> }

// The box of the step's control while it is in the DOM; re-read on resize and every ANCHOR_POLL_MS, since a view switch moves it
function useAnchor(step: TourStep | undefined): DOMRect | undefined {
  const [rect, setRect] = useState<DOMRect>();
  useEffect(() => {
    if (step === undefined || step === 'tools') return undefined;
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

export function Tour({ facts, agents, tools, onChecked }: TourProps) {
  const [saved, setSaved] = useState(readTourStep);
  const step = saved === undefined ? undefined : advancedStep(saved, facts);
  const rect = useAnchor(step);
  const save = (next: TourState): void => { writeTour(next); setSaved('step' in next ? next.step : undefined); };
  // a step done by doing is written as passed, so the next launch opens where the user is
  useEffect(() => {
    if (step === undefined || step === saved) return;
    writeTour({ step });
    setSaved(step);
  }, [step, saved]);
  if (step === undefined) return null;
  const copy = TOUR_COPY[step];
  const next = nextStep(step);
  const label = t('tour.step', { n: TOUR_STEPS.indexOf(step) + 1, total: TOUR_STEPS.length });
  const done = (): void => save({ done: true });
  return (
    <div role="dialog" aria-modal="false" aria-label={label} style={placeOf(step, rect)} className="fixed z-50 flex w-[300px] flex-col gap-2 rounded-lg border border-ring bg-popover p-3.5 text-[13px] shadow-lg">
      <b className="font-semibold text-sm">{t(copy.title)}</b>
      {copy.text.map((key) => <p key={key} className="text-muted-foreground">{t(key)}</p>)}
      {step === 'tools' && <ToolsStep agents={agents} tools={tools} onChecked={onChecked} />}
      <div className="flex items-center gap-2.5 pt-0.5 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="flex-1" />
        <Button type="button" size="xs" variant="ghost" onClick={done}>{t(copy.skip ?? 'tour.skip')}</Button>
        {copy.next && <Button type="button" size="xs" onClick={() => (next === undefined ? done() : save({ step: next }))}>{t(copy.next)}</Button>}
      </div>
    </div>
  );
}
