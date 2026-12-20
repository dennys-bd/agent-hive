// The known spawn failures (#742), by the start of the message each site writes: agents.ts, config.ts, server-spawn.ts, worktree-steps.ts,
// worktree.ts, git, node-pty and account-env.ts (AccountError, #953). The message itself can carry a path or a setup's output: only the code reaches a record. No import, so the
// page reads the same table for its short message (#945)

// #953: AccountError's message, one code per provider and code, so the page has copy for each. The lists stay local: no import
const ACCOUNT_PROVIDERS = ['claude', 'copilot', 'github'] as const;
const ACCOUNT_CODES = ['missing', 'mismatch', 'unreachable'] as const;
type AccountFailureCode = `account_${(typeof ACCOUNT_PROVIDERS)[number]}_${(typeof ACCOUNT_CODES)[number]}`;

export type SpawnFailureCode =
  | 'agent_missing' | 'no_workspace' | 'workspace_gone' | 'command_disabled' | 'setup_failed' | 'checkout_dirty' | 'git_failed' | 'pty_failed' | 'error'
  | AccountFailureCode;

const ACCOUNT_FAILURES = ACCOUNT_PROVIDERS.flatMap((provider) =>
  ACCOUNT_CODES.map((code): [RegExp, SpawnFailureCode] => [new RegExp(`^account ${provider} ${code}\\b`), `account_${provider}_${code}`]));

const SPAWN_FAILURES: readonly [RegExp, SpawnFailureCode][] = [
  ...ACCOUNT_FAILURES,
  [/^agent \S+ is not on PATH/, 'agent_missing'], [/^choose a workspace$/, 'no_workspace'], [/^workspace .+ (?:is gone|não existe mais)$/, 'workspace_gone'],
  [/^comando ".*" não está habilitado/, 'command_disabled'], [/^(?:setup|teardown) failed at (?:step \d+ of \d+|line) /, 'setup_failed'],
  [/ has changes that are not committed:$/, 'checkout_dirty'], // #945: ensureCheckout's refusal, git's porcelain lines after it
  [/^(?:fatal|error): |^base: /, 'git_failed'], [/posix_spawn|^pty /, 'pty_failed'],
];

/** Every code spawnFailureCode answers (#761): the closed set telemetry's schema checks. */
export const SPAWN_FAILURE_CODES: readonly SpawnFailureCode[] = [...new Set<SpawnFailureCode>([...SPAWN_FAILURES.map(([, code]) => code), 'error'])];

/** run.spawn_failed's code (#742): one of a closed set read from the message's first line, `error` for any other. */
export const spawnFailureCode = (message: string): SpawnFailureCode => {
  const line = message.split('\n')[0] ?? '';
  return SPAWN_FAILURES.find(([pattern]) => pattern.test(line))?.[1] ?? 'error';
};
