// The `signals` key of hive.config.json (#727, #32), out of config.ts, which is over 400 lines. Required, no default: a missing or bad value
// names its key and what it accepts, and the three signals must be ordered. The problem comes back as a `ConfigProblem`.
import { type ConfigProblem, isProblem, problem } from './reason.js';
import { isOrdered } from './signals.js';
import {
  NEW_TASKS, SIGNAL_ON_OPEN, STARTED_BEHAVIOURS, type NewTasks, type SignalBehaviour, type SignalOnOpen, type SignalSettings, type StartedBehaviour,
} from './types.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNewTasks = (value: unknown): value is NewTasks => NEW_TASKS.includes(value as NewTasks);
const NEW_TASKS_VALUES = NEW_TASKS.join(', '); // a boolean from before #32 is refused by naming the three

function parseGreen(raw: unknown): SignalSettings['green'] | ConfigProblem {
  if (!isRecord(raw)) return problem('objectWith', { field: 'signals.green', keys: 'newTasks' });
  return isNewTasks(raw.newTasks) ? { newTasks: raw.newTasks } : problem('oneOf', { field: 'signals.green.newTasks', values: NEW_TASKS_VALUES });
}

function parseRow(raw: unknown, row: 'yellow' | 'red'): SignalBehaviour | ConfigProblem {
  if (!isRecord(raw)) return problem('objectWith', { field: `signals.${row}`, keys: 'newTasks, started, workerless' });
  if (!isNewTasks(raw.newTasks)) return problem('oneOf', { field: `signals.${row}.newTasks`, values: NEW_TASKS_VALUES });
  if (!STARTED_BEHAVIOURS.includes(raw.started as StartedBehaviour)) return problem('oneOf', { field: `signals.${row}.started`, values: STARTED_BEHAVIOURS.join(', ') });
  if (typeof raw.workerless !== 'boolean') return problem('trueOrFalse', { field: `signals.${row}.workerless` });
  return { newTasks: raw.newTasks, started: raw.started as StartedBehaviour, workerless: raw.workerless };
}

/** The parsed key, or the first problem as a `ConfigProblem`. */
export function parseSignals(raw: unknown): SignalSettings | ConfigProblem {
  if (!isRecord(raw)) return problem('objectWith', { field: 'signals', keys: 'green, yellow, red, onOpen' });
  const green = parseGreen(raw.green);
  if (isProblem(green)) return green;
  const yellow = parseRow(raw.yellow, 'yellow');
  if (isProblem(yellow)) return yellow;
  const red = parseRow(raw.red, 'red');
  if (isProblem(red)) return red;
  if (!SIGNAL_ON_OPEN.includes(raw.onOpen as SignalOnOpen)) return problem('oneOf', { field: 'signals.onOpen', values: SIGNAL_ON_OPEN.join(', ') });
  const signals: SignalSettings = { green, yellow, red, onOpen: raw.onOpen as SignalOnOpen };
  return isOrdered(signals) ? signals : problem('signalsOrder');
}
