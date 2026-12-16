import { isGate } from '../../tasks.js';
import type { Flow, Stage, Transition } from '../../types.js';

// The old shapes of a wait, read as one while Settings loads its draft (#1187): a gate (approval with nothing to run) and a waitForCi stage. The
// file is written only by the next save. The node that retires both shapes (#1191) deletes this file.

// A gate runs nothing, so a leftover agent, model or session of it goes: the parser refuses them next to a wait
function asWait(stage: Stage): Stage {
  if (stage.action === 'waitForCi') return { ...stage, action: 'wait', conditions: ['ci'] };
  if (!isGate(stage)) return stage;
  const { name, from, onStart, after } = stage;
  return { name, from, ...(onStart === undefined ? {} : { onStart }), action: 'wait', conditions: ['approval'], ...(after === undefined ? {} : { after }) };
}

// {verdict} renders empty on a ciFailed transition, while the failed checks' output says what went wrong
function fromCi({ verdict, ...transition }: Transition): Transition {
  const prompt = transition.prompt === undefined ? {} : { prompt: transition.prompt.replaceAll('{verdict}', '{result.ci.output}') };
  return { ...transition, when: verdict === 'failed' ? 'ciFailed' : 'passed', ...prompt };
}

function leaving(origin: Stage | undefined, transition: Transition): Transition {
  if (origin?.action === 'waitForCi' && transition.when === 'verdict') return fromCi(transition);
  return isGate(origin) && transition.when === 'approved' ? { ...transition, when: 'passed' } : transition;
}

/** The flows with every old stage as a wait stage, and the transitions that leave one by the wait's triggers; everything else as it was. */
export const asWaits = (flows: readonly Flow[]): Flow[] =>
  flows.map((flow) => ({
    ...flow, stages: flow.stages.map(asWait),
    transitions: flow.transitions.map((transition) => leaving(flow.stages.find((s) => s.name === transition.from), transition)),
  }));
