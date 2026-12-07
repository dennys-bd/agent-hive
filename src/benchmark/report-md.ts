// report.md (#476): the aggregate as markdown, in English, and the only file that maps a run's token to its arm; blindness keeps that
// mapping out of everything a worker or the judge reads. Written to a temp file and renamed, so a reader never meets a partial file.
import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Experiment } from '../types.js';
import { type Format, HASH_SHOWN, millions, plain, usd, duration } from './format.js';
import { aggregate, type BenchReport, type DiffCell, type RatioCell, type ReportRow, type SpreadCell } from './report.js';

const NO_VALUE = '-';
const NO_STAGE = '(no stage)'; // #672: the tokens of a usage part that names no stage
const stageLabel = (stage: string): string => `tokens · ${stage === '' ? NO_STAGE : stage}`;

// A name, a criterion or a reason is the user's (or an MCP agent's) text: a newline in it would forge a line of the one file
// that maps tokens to arms, and a pipe (or a backslash before one) would split a table's cell
const escaped = (text: string): string => text.replace(/\s+/g, ' ').replaceAll('\\', '\\\\').replaceAll('|', '\\|');
const bold = (text: string, best: true | undefined): string => (best ? `**${text}**` : text);

function spreadText(cell: SpreadCell, format: Format): string {
  if (cell.value === undefined) return NO_VALUE;
  const { median, min, max } = cell.value;
  const range = cell.timeouts === undefined ? `${format(min)}–${format(max)}` : `timeout ×${cell.timeouts}`;
  return `${bold(format(median), cell.best)} (${range})`;
}
// 0/0 is no ratio: an arm whose runs ran no suite, or walked no scenario
const ratioText = (cell: RatioCell): string => (cell.total === 0 ? NO_VALUE : bold(`${cell.passed}/${cell.total}`, cell.best));
const diffText = (cell: DiffCell | undefined): string =>
  (cell === undefined ? NO_VALUE : `+${plain(cell.insertions)} −${plain(cell.deletions)}, ${plain(cell.files)} files`);

function line<C>(report: BenchReport, label: string, row: ReportRow<C>, text: (cell: C) => string): string {
  return `| ${escaped(label)} | ${report.arms.map((a) => text(row.cells[a.armId])).join(' | ')} |`;
}

function head(report: BenchReport, section: string): string[] {
  const arms = report.arms.map((a) => `${a.letter} · ${escaped(a.name)}${a.onlyPerRun ? ' (only per run)' : ''}`);
  return [`| ${section} | ${arms.join(' | ')} |`, `|${' --- |'.repeat(arms.length + 1)}`];
}

function tables(report: BenchReport): string[] {
  const x = report.execution;
  const { first, last } = report.clicks;
  const scenarios = first === undefined || last === undefined ? 'scenarios' : `${first} · ${last}`;
  return [
    ...head(report, 'execution'),
    line(report, 'tokens', x.tokens, (cell) => spreadText(cell, millions)),
    ...x.stageTokens.map((row) => line(report, stageLabel(row.key), row, (cell) => spreadText(cell, millions))),
    line(report, 'cost', x.cost, (cell) => spreadText(cell, usd)),
    line(report, 'time', x.time, (cell) => spreadText(cell, duration)), line(report, 'waiting', x.waiting, (cell) => spreadText(cell, duration)),
    line(report, 'build restarts', x.restarts, (cell) => spreadText(cell, plain)), line(report, 'diff', x.diff, diffText),
    line(report, 'tests green', x.tests, ratioText),
    '', ...head(report, 'click scenarios'), line(report, scenarios, report.clicks.row, ratioText),
    '', ...head(report, 'judge'), ...report.judgeRows.map((row) => line(report, row.key, row, (cell) => spreadText(cell, plain))),
  ];
}

function headLines(experiment: Experiment, report: BenchReport): string[] {
  const { agent, model } = report.judge;
  const judge = model === undefined ? agent : `${agent} · ${model}`;
  const notes = [
    `experiment ${experiment.id}`, `seed ${experiment.seedHash.slice(0, HASH_SHOWN)}`, `plugin ${experiment.plugin.hash.slice(0, HASH_SHOWN)}`,
    `${report.rounds} rounds`, `judged by ${judge}`,
    ...(report.unpaired.length === 0 ? [] : [`unpaired: ${report.unpaired.join(', ')}`]),
    ...(report.mixedRubrics ? ['judged by more than one rubric'] : []),
  ];
  return [`# ${escaped(experiment.name)}`, '', notes.join(' · ')];
}

// The one place a token meets its arm: every run of the arm, eligible or not
function armLines(experiment: Experiment): string[] {
  const runs = experiment.rounds.flatMap((r) => r.runs);
  return experiment.arms.map((arm) => `- ${arm.letter} · ${escaped(arm.name)}: ${runs.filter((r) => r.armId === arm.id).map((r) => r.token).join(', ')}`);
}

// #1088: a reason is the run's own text, so it goes through escaped like a sleep's
function erroredLine(report: BenchReport): string[] {
  if (report.errored.length === 0) return [];
  const runs = report.errored.map((r) => {
    const median = r.inMedian ? 'in the median' : 'left out';
    return `${r.letter} ${r.token} (${r.reason === undefined ? median : `${escaped(r.reason)}, ${median}`})`;
  });
  return [`Runs that ended in error: ${runs.join(', ')}`];
}

function noteLines(report: BenchReport): string[] {
  const runs = report.intervened.map((r) => `${r.letter} ${r.token} (${r.inMedian ? 'in the median' : 'left out'})`);
  const filter = report.filter === 'in' ? 'enter the median' : 'left out';
  const interventions = runs.length === 0 ? [] : [`Runs with interventions (${filter}, per-run overrides applied): ${runs.join(', ')}`];
  return [...interventions, ...erroredLine(report), ...report.sleeps.map((s) => `Round ${s.round} slept ${s.times}× for ${duration(s.ms)} (${s.reasons.map(escaped).join('; ')}).`)];
}

/** The report as markdown (#476): the head line, the arms with their tokens, the intervention, errored and sleep lines, one table per section. */
export function renderReport(experiment: Experiment, report: BenchReport): string {
  return [...headLines(experiment, report), '', ...armLines(experiment), '', ...noteLines(report), '', ...tables(report), ''].join('\n');
}

/** <dir>/report.md with the filter in (#476): the route writes it on demand, 3.2 after a round's evaluation, 3.4 after a re-evaluation. */
export async function writeReport(dir: string, experiment: Experiment, now: number): Promise<void> {
  const path = join(dir, 'report.md');
  // A unique temp name: the route and the scheduler may write at once, and the last rename wins whole
  const temp = `${path}.${randomUUID()}.tmp`;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(temp, renderReport(experiment, aggregate(experiment, 'in', now)));
  await rename(temp, path);
}
