// The telemetry answer and what overrides it (#761): telemetry.json in the home, the environment switches, and the status they add up to. In the
// home and not in hive.config.json, which is copied to benchmark run homes and between machines: a yes is for one home only.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeAtomically } from './daemon-files.js';
import type { Logger } from './log.js';
import { TELEMETRY_POLICY } from './telemetry-events.js';
import type { TelemetryBlock, TelemetryStatus } from './types.js';

export const TELEMETRY_FILE = 'telemetry.json';
const SALT_BYTES = 32;

const CHOICE = z.strictObject({
  policy: z.number().int().nonnegative(), choice: z.enum(['on', 'off']), changedAt: z.iso.datetime(),
  installId: z.uuid().optional(), salt: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).refine(({ choice, installId, salt }) => choice === 'off' || (installId !== undefined && salt !== undefined), 'an opt-in has an install id and a salt');
/** The saved answer. installId and salt are born with the first yes, outlive a no, and go with erase. */
export type TelemetryChoice = z.infer<typeof CHOICE>;

const SWITCHES: readonly (readonly [string, TelemetryBlock])[] = [['DO_NOT_TRACK', 'do_not_track'], ['AGENT_HIVE_TELEMETRY_DISABLED', 'product_disabled']];
const CI_VARIABLES = ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'CIRCLECI', 'BUILDKITE', 'JENKINS_URL', 'TF_BUILD'];
const ON = ['1', 'true'];
const OFF = ['', '0', 'false'];
const wordOf = (env: NodeJS.ProcessEnv, name: string): string => (env[name] ?? '').trim().toLowerCase();

function isSwitchOn(env: NodeJS.ProcessEnv, name: string, warn: (message: string) => void): boolean {
  const word = wordOf(env, name);
  if (!ON.includes(word) && !OFF.includes(word)) warn(`telemetry: ${name} has an unknown value, expected 1 or true`); // never the value: it may be anything
  return ON.includes(word);
}

export interface BlockFacts { env: NodeJS.ProcessEnv; key: string | undefined; isBenchmarkRun: boolean; warn(message: string): void }

/** What keeps this daemon from sending, whatever the answer; undefined when nothing does. */
export function telemetryBlock({ env, key, isBenchmarkRun, warn }: BlockFacts): TelemetryBlock | undefined {
  const switched = SWITCHES.filter(([name]) => isSwitchOn(env, name, warn)); // both read, so each bad value warns
  if (switched[0] !== undefined) return switched[0][1];
  if (CI_VARIABLES.some((name) => !OFF.includes(wordOf(env, name)))) return 'ci';
  if (key === undefined) return 'no_key';
  return isBenchmarkRun ? 'benchmark_run' : undefined;
}

/** The status (#761): what blocks first, then the answer. A yes to an older list is no answer to this one. */
export function telemetryStatus(block: TelemetryBlock | undefined, choice: TelemetryChoice | undefined): TelemetryStatus {
  if (block !== undefined) return { state: 'disabled', reason: block };
  if (choice?.choice === 'off') return { state: 'disabled', reason: 'user_opt_out' };
  return choice !== undefined && choice.policy >= TELEMETRY_POLICY ? { state: 'enabled' } : { state: 'pending' };
}

/** The saved answer; undefined when there is none, and for a file that cannot be read or fails its check, which must never read as a yes. */
export function readChoice(home: string, log: Pick<Logger, 'error'>): TelemetryChoice | undefined {
  try {
    return CHOICE.parse(JSON.parse(readFileSync(join(home, TELEMETRY_FILE), 'utf8')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.error('telemetry: telemetry.json not readable, nothing is sent');
    return undefined;
  }
}

/** Throws when the home cannot be written: the caller says so to the user. */
export const writeChoice = (home: string, choice: TelemetryChoice): void => writeAtomically(join(home, TELEMETRY_FILE), `${JSON.stringify(choice)}\n`);

/** A yes to today's list, on the install id and salt of an earlier one when there are any. */
export const optIn = (last: TelemetryChoice | undefined, now: string): TelemetryChoice =>
  ({ policy: TELEMETRY_POLICY, choice: 'on', changedAt: now, installId: last?.installId ?? randomUUID(), salt: last?.salt ?? randomBytes(SALT_BYTES).toString('hex') });

/** A no. `last` keeps its id and salt for a later yes; without it (erase) they are gone. */
export const optOut = (last: TelemetryChoice | undefined, now: string): TelemetryChoice => ({ ...last, policy: TELEMETRY_POLICY, choice: 'off', changedAt: now });
