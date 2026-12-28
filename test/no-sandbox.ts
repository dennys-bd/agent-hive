// A benchmark run's workers test inside Claude Code's Bash sandbox (src/benchmark/sandbox.ts), which refuses what these tests need. Red there
// on every run, they sent each worker after a failure that was not its own. CI and a run's evaluation test outside it and skip none of them.
const inSandbox = process.env.SANDBOX_RUNTIME === '1'; // set by the sandbox itself for every command it runs

export const NO_PTY: string | false = inSandbox && 'the sandbox opens no pty (posix_spawnp fails) and has no setting that allows one';
export const NO_SHORT_TMP: string | false = inSandbox && 'the sandbox refuses a folder right under /tmp, where a walk keeps its sockets (SOCKETS_PREFIX)';
export const NO_FILE_EVENTS: string | false = inSandbox && 'the sandbox keeps macOS\'s file events from fs.watch';
