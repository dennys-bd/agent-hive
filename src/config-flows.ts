import { parseTransitions, type SourcesParser } from './config-transitions.js';
import { flatten, isFlowName } from './flows.js';
import { onSource } from './tasks.js';
import { END, type Flow, type Stage } from './types.js';
import { failField } from './reason.js';

// comb.flows in hive.config.json (#564), out of config.ts, which is over 400 lines.
// config.ts's own stage and source-map parsers are handed in: config.ts calls this file, so importing it back would make the two import each other.


const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export interface FlowParsers { stage(raw: unknown, field: string): Stage; sources: SourcesParser }

interface NamedFlow { name: string; stages: Stage[] }

// Names are unique inside the flow and across flows (decision 4), so a stage name alone places a task; "end" is a transition's target
function checkStageNames(stages: Stage[], at: string, before: readonly NamedFlow[]): void {
  stages.forEach((stage, i) => {
    if (stage.name === END) failField(`${at}.stages[${i}].name`, 'stageNamedEnd');
    if (stages.findIndex((s) => s.name === stage.name) !== i) failField(`${at}.stages[${i}].name`, 'unique');
    const holder = before.find((f) => f.stages.some((s) => s.name === stage.name));
    if (holder !== undefined) failField(`${at}.stages[${i}].name`, 'stageTaken', { stage: stage.name, flow: holder.name });
  });
}

// One flow's name and stages (rules 3 and 4): the transitions wait for every flow's stages, since an error names the flow that holds a stage
function parseFlowStages(raw: unknown, f: number, parse: FlowParsers, before: readonly NamedFlow[]): NamedFlow & { transitions: unknown } {
  const at = `comb.flows[${f}]`;
  if (!isRecord(raw)) return failField(at, 'object');
  if (!isFlowName(raw.name)) return failField(`${at}.name`, 'trimmedString');
  const name = raw.name;
  if (before.some((other) => other.name === name)) failField(`${at}.name`, 'flowTaken', { flow: name });
  if (!Array.isArray(raw.stages) || raw.stages.length === 0) return failField(`${at}.stages`, 'nonEmptyArray');
  const stages = raw.stages.map((stage: unknown, i: number) => parse.stage(stage, `${at}.stages[${i}]`));
  checkStageNames(stages, at, before);
  return { name, stages, transitions: raw.transitions };
}

/** comb.flows (#564): required, non-empty, each flow named, with stages and transitions. */
export function parseFlows(comb: Record<string, unknown>, sourceNames: readonly string[], parse: FlowParsers): Flow[] {
  for (const flat of ['stages', 'transitions']) {
    if (comb[flat] !== undefined && comb.flows !== undefined) failField(`comb.${flat}`, 'flatFlows');
  }
  if (comb.flows === undefined) failField('comb.flows', 'required');
  if (!Array.isArray(comb.flows) || comb.flows.length === 0) failField('comb.flows', 'nonEmptyArray');
  const parsed: Array<NamedFlow & { transitions: unknown }> = []; // each flow is judged against the ones before it
  for (const [f, raw] of (comb.flows as unknown[]).entries()) parsed.push(parseFlowStages(raw, f, parse, parsed));
  const flows = parsed.map((flow, f): Flow => {
    const others = parsed.filter((_, o) => o !== f).map((o) => ({ name: o.name, stages: o.stages, transitions: [] }));
    const scope = { field: `comb.flows[${f}].transitions`, flow: flow.name, stages: flow.stages, others };
    return { name: flow.name, stages: flow.stages, transitions: parseTransitions(flow.transitions, scope, parse.sources) };
  });
  const silent = sourceNames.find((name) => !flatten(flows).stages.some((s) => (onSource(s.from, name)?.length ?? 0) > 0));
  if (silent !== undefined) failField('comb.flows', 'sourceWithoutStage', { source: silent });
  return flows;
}
