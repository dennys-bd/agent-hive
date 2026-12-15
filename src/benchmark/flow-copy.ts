import { CONFIG_FILE, parseStage } from '../config.js';
import { parseFlows } from '../config-flows.js';
import { checkClearedResumes, type SourcesParser } from '../config-transitions.js';
import { isControlExceptTab, resolveCommand } from '../run-commands.js';
import { checksApproval, runsAgent } from '../stage-agent.js';
import type { BenchFlow, BenchStage, BenchTransition, Config, Stage, StageOverride, Transition, Trigger } from '../types.js';
import { STAGE_OVERRIDE_FIELDS } from './arms.js';
import { canonicalJson } from './canonical.js';
import { STAGE_NAME, STAGE_OVERRIDE } from './schemas.js';
import { DONE_STAGE } from './watcher.js';
import { flatten } from '../flows.js';

export type FlowCopy = { flow: BenchFlow } | { refused: string };
type Comb = Pick<Config, 'comb' | 'defaultAgent'>;

const isFilled = (record: object | undefined): boolean => record !== undefined && Object.keys(record).length > 0;

// DONE_STAGE is where the run holds finished tasks; a stage a run cannot wait on is no refusal since #672, skipWaits takes it out
function refusal(stages: readonly Stage[]): string | undefined {
  if (stages.length === 0) return 'the flow has no stage';
  if (stages.some((s) => s.name === DONE_STAGE)) return `a stage is named ${DONE_STAGE}, the stage a run holds its finished tasks in`;
  const unnamed = stages.find((s) => !STAGE_NAME.safeParse(s.name).success);
  return unnamed === undefined ? undefined : `a stage is named ${unnamed.name}, a name an arm cannot override`;
}

// The agent is frozen so a later change of the default agent in Settings cannot change the experiment (#536); a stage a draft adds keeps that (#1077)
const frozenAgent = (stage: BenchStage, defaultAgent: Config['defaultAgent']): BenchStage =>
  (runsAgent(stage) ? { ...stage, agent: stage.agent ?? defaultAgent } : stage);

/** The flow with the default agent on every stage that runs one and names none (#1077 decision 6). */
export const withAgents = (flow: BenchFlow, defaultAgent: Config['defaultAgent']): BenchFlow =>
  ({ ...flow, stages: flow.stages.map((s) => frozenAgent(s, defaultAgent)) });

// from/onStart talk to a source the run does not have. after is dropped too: a delayed deleteActivity ("Done · 5d") would hold every run
// until its timeout, and so is maxWorkers: 0, which would pause the run for as long. approval stays: the run presses its own gates (#1090)
function benchStage(stage: Stage, defaultAgent: Config['defaultAgent']): { stage: BenchStage; dropped: string[] } {
  const { from, onStart, after, maxWorkers, ...rest } = stage;
  const dropped = [
    isFilled(from) ? `${stage.name}.from` : '', isFilled(onStart) ? `${stage.name}.onStart` : '',
    after === undefined ? '' : `${stage.name}.after`, maxWorkers === undefined ? '' : `${stage.name}.maxWorkers`,
  ].filter((d) => d !== '');
  return { stage: frozenAgent(rest, defaultAgent), dropped };
}

// sources move a card the run does not have; approved and feedback stay, since the copy keeps its gates (#1090)
function benchTransition(transition: Transition): { transition: BenchTransition; dropped: string[] } {
  const { sources, ...kept } = transition;
  return { transition: kept, dropped: isFilled(sources) ? [`${transition.from} → ${transition.to}.sources`] : [] };
}

// Only { name, line }: a command's env may hold a token, and the timeout means nothing to a run's one-shot stage
function commandLines(stages: readonly Stage[], commands: Config['comb']['commands'], workspace: string): { lines: { name: string; line: string }[] } | { refused: string } {
  const lines: { name: string; line: string }[] = [];
  for (const stage of stages) {
    for (const name of stage.action === 'commands' ? stage.commands ?? [] : []) {
      if (lines.some((l) => l.name === name)) continue;
      const found = commands.find((c) => c.name === name);
      const line = found === undefined ? undefined : resolveCommand(found, workspace);
      if (line === undefined) return { refused: `stage ${stage.name} runs ${name}, which has no line in workspace ${workspace}` };
      lines.push({ name, line });
    }
  }
  return { lines };
}

type Wiring = { stages: Stage[]; transitions: Transition[] };
// #1190: the outcomes of the conditions a run does not have, since it has no PR
const PR_TRIGGERS: readonly Trigger[] = ['ciFailed', 'changesRequested', 'merged'];
// #672, #1190: what a run cannot wait on: a wait for CI, and a wait stage that does not check approval
const isSkipped = (stage: Stage): boolean => stage.action === 'waitForCi' || (stage.action === 'wait' && !checksApproval(stage));
const waitedFor = (stage: Stage): string => (stage.action === 'waitForCi' ? 'CI' : (stage.conditions ?? []).join(', '));
const leavesPassed = (transitions: readonly Transition[], name: string): boolean => transitions.some((t) => t.from === name && t.when === 'passed');
// a wait for CI passes by verdict, a wait stage by its own trigger
const passedExit = (transitions: readonly Transition[], name: string): Transition | undefined =>
  transitions.find((t) => t.from === name && (t.when === 'passed' || (t.when === 'verdict' && t.verdict === 'passed')));
const sameTrigger = (a: Transition, b: Transition): boolean => a.from === b.from && a.when === b.when && a.verdict === b.verdict;
const continued = (t: Transition): string | undefined => (typeof t.session === 'object' ? t.session.continueOf : undefined);

// The keys of the dropped conditions go too: left there, the parser would refuse the copy at its next edit
function approvalOnly(stage: Stage): Stage {
  if (!checksApproval(stage)) return stage;
  const { reviewsExcept: _except, ciChecks: _ci, checks: _checks, rerunOnce: _rerun, timeout: _timeout, queueTimeout: _queue, ...kept } = stage;
  return { ...kept, conditions: ['approval'] };
}

// #1190: every condition but approval counts as met in a run, so their transitions go; merged stands in for a passed exit the wait lacks
function narrowOne(wiring: Wiring, wait: Stage): Wiring {
  const hasPassed = leavesPassed(wiring.transitions, wait.name);
  return {
    stages: wiring.stages.map((s) => (s.name === wait.name ? approvalOnly(s) : s)),
    transitions: wiring.transitions.flatMap((t): Transition[] => {
      if (t.from !== wait.name || !PR_TRIGGERS.includes(t.when)) return [t];
      return t.when === 'merged' && !hasPassed ? [{ ...t, when: 'passed' }] : [];
    }),
  };
}

// What the copy took out of one stage's waiting, read from the flow as it was: a skipped stage is one entry, its transitions unlisted
function waitDropped(stage: Stage, transitions: readonly Transition[]): string[] {
  if (isSkipped(stage)) return [`${stage.name} (waits for ${waitedFor(stage)}): skipped`];
  if (!checksApproval(stage)) return [];
  const removed = (stage.conditions ?? []).filter((c) => c !== 'approval');
  const hasPassed = leavesPassed(transitions, stage.name);
  const gone = transitions.filter((t) => t.from === stage.name && PR_TRIGGERS.includes(t.when));
  return [
    ...(removed.length === 0 ? [] : [`${stage.name}.conditions: ${removed.join(', ')}`]),
    ...gone.map((t) => `${t.from} → ${t.to} (${t.when})${t.when === 'merged' && !hasPassed ? ': taken as passed' : ''}`),
  ];
}

// #672: a stage is skipped through its passed exit, so each needs one, and one that passes into another skipped stage would not leave them
function skipRefusal({ stages, transitions }: Wiring): string | undefined {
  for (const stage of stages.filter(isSkipped)) {
    const exit = passedExit(transitions, stage.name);
    const needed = stage.action === 'wait' ? 'passed or merged' : 'passed';
    if (exit === undefined) return `stage ${stage.name} waits for ${waitedFor(stage)} and has no ${needed} exit to skip it by`;
    if (stages.some((s) => s.name === exit.to && isSkipped(s))) return `stage ${stage.name} passes into ${exit.to}, which a run skips too`;
  }
  return undefined;
}

// #672: what entered the wait goes where its passed exit goes; the incoming prompt and session, when set, win over the exit's
function rewired(into: Transition, exit: Transition): Transition {
  return {
    ...into, to: exit.to,
    ...(into.prompt === undefined && exit.prompt !== undefined ? { prompt: exit.prompt } : {}),
    ...(into.session === undefined && exit.session !== undefined ? { session: exit.session } : {}),
  };
}

// The wait's own transitions go with it, and with the stage its approval and handoff
function skipOne(wiring: Wiring, skipped: Stage): Wiring {
  const exit = passedExit(wiring.transitions, skipped.name);
  if (exit === undefined) return wiring; // skipRefusal already refused it
  return {
    stages: wiring.stages.filter((s) => s.name !== skipped.name),
    transitions: wiring.transitions.filter((t) => t.from !== skipped.name).map((t) => (t.to === skipped.name ? rewired(t, exit) : t)),
  };
}

// #672: once rewired, nothing may resume a skipped stage's session, and no stage may leave twice on one trigger
function wiringRefusal(wiring: Wiring, skipped: readonly string[]): string | undefined {
  const resumes = wiring.transitions.find((t) => skipped.includes(continued(t) ?? ''));
  if (resumes !== undefined) return `${resumes.from} → ${resumes.to} continues the session of ${continued(resumes) ?? ''}, which a run skips`;
  const twice = wiring.transitions.find((t, i) => wiring.transitions.findIndex((o) => sameTrigger(o, t)) !== i);
  return twice === undefined ? undefined : `stage ${twice.from} has two exits on ${twice.verdict ?? twice.when} in the run's copy, which keeps no sources`;
}

/** The flow as a run can wait in it (#672, #1190): a run has no PR and no CI, so a wait stage that checks approval keeps that condition alone,
 *  and any other wait, a wait for CI included, is skipped: what entered it goes to its passed exit's target. dropped lists both. Narrowed
 *  first, so a merged exit taken as passed is there to skip by. */
function skipWaits(stages: readonly Stage[], transitions: readonly Transition[]): (Wiring & { dropped: string[] }) | { refused: string } {
  const narrowed = stages.filter((s) => s.action === 'wait').reduce<Wiring>(narrowOne, { stages: [...stages], transitions: [...transitions] });
  const dropped = stages.flatMap((s) => waitDropped(s, transitions));
  const skipped = narrowed.stages.filter(isSkipped);
  if (skipped.length === 0) return { ...narrowed, dropped };
  const refused = skipRefusal(narrowed);
  if (refused !== undefined) return { refused };
  const wiring = skipped.reduce<Wiring>(skipOne, narrowed);
  const broken = wiringRefusal(wiring, skipped.map((s) => s.name));
  return broken === undefined ? { ...wiring, dropped } : { refused: broken };
}

/** The workspace's flow as an experiment's base keeps it (#536), or the reason the Hive cannot run it. */
export function copyFlow(config: Comb, workspace: string, now: Date): FlowCopy {
  const { commands } = config.comb;
  const flat = flatten(config.comb.flows);
  const refused = refusal(flat.stages);
  if (refused !== undefined) return { refused };
  const skipped = skipWaits(flat.stages, flat.transitions);
  if ('refused' in skipped) return skipped;
  const { stages, transitions } = skipped;
  const resolved = commandLines(stages, commands, workspace);
  if ('refused' in resolved) return resolved;
  const copiedStages = stages.map((s) => benchStage(s, config.defaultAgent));
  const copiedTransitions = transitions.map((t) => benchTransition(t));
  return {
    flow: {
      copiedAt: now.toISOString(), stages: copiedStages.map((c) => c.stage), commands: resolved.lines,
      transitions: copiedTransitions.map((c) => c.transition),
      dropped: [...skipped.dropped, ...[...copiedStages, ...copiedTransitions].flatMap((c) => c.dropped)],
    },
  };
}

/** Where a run's tasks start (#672): a stage of the copy; DONE_STAGE holds the finished ones and runs nothing. */
export function entryIssues(flow: BenchFlow): string[] {
  if (flow.entry === undefined) return [];
  if (flow.entry === DONE_STAGE) return [`base.flow.entry: ${DONE_STAGE} is where a run holds its finished tasks`];
  return flow.stages.some((s) => s.name === flow.entry) ? [] : ['base.flow.entry: no such stage in the flow'];
}

// Which stages a field means something on: the agent's fields on a stage that runs an agent, the rest on their own action
const FITS: Record<keyof StageOverride, (stage: BenchStage) => boolean> = {
  agent: runsAgent, model: runsAgent, prompt: runsAgent, skill: (s) => s.action === 'skill', commands: (s) => s.action === 'commands',
  judge: (s) => s.action === 'evaluate', threshold: (s) => s.action === 'evaluate',
};
const misfits = (stage: BenchStage, fields: StageOverride, label: string): string[] =>
  (Object.keys(fields) as (keyof StageOverride)[]).filter((k) => !FITS[k](stage)).map((k) => `${label}: ${k} does not fit a stage that ${stage.action ?? 'runs a prompt'}`);

function fieldIssues(stage: BenchStage, commands: readonly { name: string }[]): string[] {
  const editable = Object.fromEntries(Object.entries(stage).filter(([k]) => (STAGE_OVERRIDE_FIELDS as readonly string[]).includes(k)));
  const parsed = STAGE_OVERRIDE.safeParse(editable);
  const issues = parsed.success ? [] : parsed.error.issues.map((i) => `base.flow.${stage.name}: ${i.path.join('.')} ${i.message}`);
  // a base has a model or none: null (the agent's default) only means something on an arm
  const nullModel = editable.model === null ? [`base.flow.${stage.name}: model cannot be null on a base`] : [];
  const missing = (stage.commands ?? []).filter((c) => !commands.some((l) => l.name === c)).map((c) => `base.flow.${stage.name}: no line for command ${c}`);
  return [...issues, ...nullModel, ...missing, ...misfits(stage, editable, `base.flow.${stage.name}`)];
}

/** What an arm's stage overrides may not do (#536), against the flow they apply to: name a stage the flow lacks, a command it has no line
 *  for, or a field the stage's action does not take. Shared by the arm route and benchmark_draft. */
export function overrideIssues(flow: BenchFlow, stages: Record<string, StageOverride>): string[] {
  return Object.entries(stages).flatMap(([name, fields]) => {
    const stage = flow.stages.find((s) => s.name === name);
    if (stage === undefined) return [`stage ${name}: no such stage in the flow`];
    const missing = (fields.commands ?? []).filter((c) => !flow.commands.some((l) => l.name === c)).map((c) => `stage ${name}: no line for command ${c}`);
    return [...misfits(stage, fields, `stage ${name}`), ...missing];
  });
}

const present = (issues: readonly string[]): string[] => issues.filter((issue) => issue !== '');

// The parser's "hive.config.json: "comb.flows[0].<rest>" <what>", read back as the base's own path
const PARSER_FAULT = /^hive\.config\.json: "comb\.flows\[0\]\.?([^"]*)" ([\s\S]*)$/;

// A copied flow talks to no source: isFlow refuses a transition's sources before this runs, so this only guards a direct caller
const noSources: SourcesParser = (_raw, field) => {
  throw new Error(`${CONFIG_FILE}: "${field}" names no source: a run has none`);
};

function asIssue(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const fault = PARSER_FAULT.exec(message);
  if (fault === null) return `base.flow: ${message}`;
  return `base.flow${fault[1] === '' ? '' : `.${fault[1]}`}: ${fault[2]}`;
}

/** The flow's structure as hive.config.json checks a flow (#1077 decision 2): one flow, no source, then the cleared resumes. The parser stops
 *  at its first problem, so this answers one. checkResumedAgents is left out: an arm's agents may differ, and runStages handles that (decision 3). */
function structureIssue(flow: BenchFlow): string | undefined {
  const comb = { flows: [{ name: 'experiment', stages: flow.stages.map((s) => ({ ...s, from: {} })), transitions: flow.transitions }] };
  try {
    const flows = parseFlows(comb, [], { stage: (raw, field) => parseStage(raw, field, []), sources: noSources });
    for (const f of flows) checkClearedResumes(f.stages, f.transitions, 'comb.flows[0]');
    return undefined;
  } catch (err) {
    return asIssue(err);
  }
}

/** What copyFlow drops or refuses (#536, #672), as a refusal here: a run has no PR, no CI and no source, and an after or a maxWorkers would hold
 *  the run until its timeout, as would a wait on anything but approval (#1190). A gate stays on any stage the parser allows it on; a manual one
 *  needs an approval to keep (#1090). Exported for its test: the parser still refuses the other conditions before this reads them. */
export function runIssues(stage: BenchStage, i: number): string[] {
  const at = `base.flow.stages[${i}]`;
  const isApproved = stage.approval === true || checksApproval(stage);
  return present([
    stage.name === DONE_STAGE ? `${at}.name: ${DONE_STAGE} is the stage a run holds its finished tasks in` : '',
    STAGE_NAME.safeParse(stage.name).success ? '' : `${at}.name: ${stage.name} is a name an arm cannot override`,
    stage.action === 'waitForCi' ? `${at}.action: a run has no CI to wait for` : '',
    stage.action === 'wait' && (stage.conditions ?? []).some((c) => c !== 'approval') ? `${at}.conditions: a run has no PR, so a wait checks approval only` : '',
    stage.manualApproval !== undefined && stage.manualApproval !== true ? `${at}.manualApproval: must be true or absent` : '', // the watcher reads any other value as not manual
    stage.manualApproval !== undefined && !isApproved ? `${at}.manualApproval: only a stage with approval waits for a person` : '',
    stage.after === undefined ? '' : `${at}.after: would hold the run until its timeout`,
    stage.maxWorkers === undefined ? '' : `${at}.maxWorkers: a run caps no stage`,
  ]);
}

const hasControl = (value: string): boolean => [...value].some(isControlExceptTab);

// The lines are the experiment author's own text (#1077 decision 5); a stage's commands must name one of them, which fieldIssues checks.
// Checked as the config's parseCommands checks them (names compared trimmed, no control character), so the run's config never refuses them later
function commandIssues(commands: BenchFlow['commands']): string[] {
  return commands.flatMap(({ name, line }, i) => present([
    name.trim() === '' ? `base.flow.commands[${i}].name: must be a non-empty name` : '',
    name.trim() !== '' && commands.findIndex((c) => c.name.trim() === name.trim()) !== i ? `base.flow.commands[${i}].name: must be unique` : '',
    hasControl(name) ? `base.flow.commands[${i}].name: must not contain control characters` : '',
    line.trim() === '' ? `base.flow.commands[${i}].line: must be a non-empty line` : '',
    hasControl(line) ? `base.flow.commands[${i}].line: must not contain control characters` : '',
  ]));
}

// copiedAt and dropped describe the copy, which the dialog's note shows; an edit is no copy (#1077 decision 7)
const copyIssues = (stored: BenchFlow, next: BenchFlow): string[] => present([
  next.copiedAt === stored.copiedAt ? '' : 'base.flow.copiedAt: is when the flow was copied and cannot change',
  canonicalJson(next.dropped) === canonicalJson(stored.dropped) ? '' : 'base.flow.dropped: is what the copy took out and cannot change',
]);

/** What a patched base's flow may not do (#1077): fail the config's own flow check, which answers alone; or, all together, change the copy's
 *  record, hold a bad command line, break a run's rule, give a stage field a bad value or name a command it has no line for, or a bad entry.
 *  stored is read only for copiedAt and dropped; next is checked as it will be written, its agents frozen. */
export function flowIssues(stored: BenchFlow, next: BenchFlow, defaultAgent: Config['defaultAgent']): string[] {
  const flow = withAgents(next, defaultAgent);
  const structure = structureIssue(flow);
  if (structure !== undefined) return [structure];
  return [
    ...copyIssues(stored, flow), ...commandIssues(flow.commands), ...flow.stages.flatMap(runIssues),
    ...flow.stages.flatMap((s) => fieldIssues(s, flow.commands)), ...entryIssues(flow),
  ];
}
