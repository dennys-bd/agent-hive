import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setImmediate as settle } from 'node:timers/promises';
import { ANSWER_SETTLE_MS, KEY_GAP_MS, SCREEN_TAIL_CHARS, STARTUP_LIVENESS_MS, type StartupDeps, type StartupRun, startupGuard, watchStartup } from '../src/benchmark/startup-guard.js';
import { runClone } from '../src/benchmark/git.js';
import type { RunMode } from '../src/benchmark/run-mode.js';
import type { AgentId, HiveEvent, Worker } from '../src/types.js';
import { fakeLog } from './fakes.js';

const RUN = 'W1';
// Claude Code 2.1.334's folder-trust screen as its renderer draws it, split inside its question: "No, exit" comes first,
// under the cursor, so Enter alone would leave
const TRUST_CHUNKS = [
  '\x1b[2J\x1b[1;1H\x1b[1mQuick safety check:\x1b[0m Is this a project you created or one you ',
  'trust?\r\nTrusting this folder loads .claude/settings.local.json.\r\n\x1b[36m\u276f No,\x1b[1Cexit\x1b[0m\r\n  Yes, I trust this folder and its repository\r\n',
];
// An older layout, with "Yes" first under the cursor
const YES_FIRST = 'Is this a project you created or one you trust?\r\n\x1b[36m\u276f 1. Yes, I trust this folder\x1b[0m\r\n  2. No, exit\r\n';
// Claude Code 2.1.358's, captured from the binary in a pty (only the folder's path changed), split between its two options
const REWORDED_CHUNKS = [
  '\x1b7\x1b[r\x1b8\x1b[?25h\x1b[?25l\x1b[?2004h\x1b[?2031h\x1b[?1004h\r\r\n\x1b[38;5;220m\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\x1b[m\r\r\n \x1b[38;5;220;1mTrust this folder?\x1b[m\r\r\n\r\n \x1b[1m/h/benchmark/e1/clone\x1b[m\r\r\n\r\n Files here can run code without asking. \x1b]8;id=tq3bj3;https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust\x07\x1b[38;5;248mLearn more: https://code.claude.com/docs/en/permissions\x1b]8;;\x07\x1b[m\r\r\n\r\n \x1b[38;5;153m\u276f \x1b[4GNo, exit',
  '\x1b[m\r\r\n   Yes, I trust this folder\r\r\n\r\n \x1b[38;5;248menter to confirm \u00b7 \x1b[21Gesc to cancel\x1b[m\r\r\n\x1b[2G\x1b[4A\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c\x1b[c',
];
// The same version's in a git worktree with a run's flags, captured the same way: it asks about the repository
const REPOSITORY_CHUNKS = [
  '\x1b7\x1b[r\x1b8\x1b[?25h\x1b[?25l\x1b[?2004h\x1b[?2031h\x1b[?1004h\r\r\n\x1b[38;5;220m\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\x1b[m\r\r\n \x1b[38;5;220;1mTrust this repository?\x1b[m\r\r\n\r\n \x1b[1m/h/benchmark/e1/clone\x1b[m\r\r\n\r\n Files here can run code without asking. \x1b]8;id=tq3bj3;https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust\x07\x1b[38;5;248mLearn more: https://code.claude.com/docs/en/permissions\x1b]8;;\x07\x1b[m\r\r\n\r\n \x1b[38;5;153m\u276f \x1b[4GNo, exit',
  '\x1b[m\r\r\n   Yes, I trust this repository\r\r\n\r\n \x1b[38;5;248menter to confirm \u00b7 \x1b[21Gesc to cancel\x1b[m\r\r\n\x1b[2G\x1b[4A\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c\x1b[c',
];
const PICK_YES = ['\x1b[B', '\r'];
const SIGN_OF_LIFE = '2026-12-01T10:00:00.000Z';

// Both path flavours on every OS (the Windows lane rule): a root, a worktree under it, and a sibling that shares the root's prefix
const FLAVOURS = [
  { name: 'posix', paths: path.posix, root: '/h/benchmark/e1/clone', inside: '/h/benchmark/e1/clone/.hive/worktrees/hive-1-task', sibling: '/h/benchmark/e1/clone-x/w' },
  { name: 'win32', paths: path.win32, root: 'C:\\h\\benchmark\\e1\\clone', inside: 'C:\\h\\benchmark\\e1\\clone\\.hive\\worktrees\\hive-1-task', sibling: 'C:\\h\\benchmark\\e1\\clone-x\\w' },
] as const;
const POSIX = FLAVOURS[0];

interface Rig {
  deps: StartupDeps;
  run: StartupRun;
  writes: string[];
  kills: string[];
  events: HiveEvent[];
  lines: string[];
  unsubscribed(): number;
  armed(): number; // timers armed and not cancelled
  emit(data: string): void;
  exit(): void;
  fire(): Promise<void>; // fires every armed liveness timer and lets its dispatch land
  tick(once?: boolean): void; // fires every armed answer timer, and those they arm unless once
  seen(): void; // the run's first hook arrived
  freed(): void; // no worker holds the run any more
}

function rig(agent: AgentId = 'claude', flavour: (typeof FLAVOURS)[number] = POSIX, cwd: string = flavour.inside): Rig {
  const writes: string[] = [];
  const kills: string[] = [];
  const events: HiveEvent[] = [];
  const timers: { fire(): void; ms: number; cancelled: boolean }[] = [];
  let worker: Pick<Worker, 'seenAt'> | undefined = {};
  let onData: (data: string) => void = () => undefined;
  let onExit: (exitCode: number, killed: boolean) => void = () => undefined;
  let unsubscribed = 0;
  const { log, lines } = fakeLog();
  const deps: StartupDeps = {
    dispatch: async (event) => { events.push(event); return []; },
    log,
    worker: () => worker,
    setTimer: (fire, ms) => {
      assert.ok([STARTUP_LIVENESS_MS, ANSWER_SETTLE_MS, KEY_GAP_MS].includes(ms), `unexpected timer ${ms}`);
      const timer = { fire, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    },
  };
  const pty: StartupRun['machine']['pty'] = {
    subscribe: (ptyId, data, exit) => {
      assert.equal(ptyId, RUN);
      onData = data;
      onExit = exit;
      return () => { unsubscribed += 1; };
    },
    write: (_ptyId, data) => { writes.push(data); return true; },
    kill: (ptyId) => { kills.push(ptyId); return true; },
  };
  const run: StartupRun = { ptyId: RUN, agent, cwd, trustRoot: flavour.root, machine: { pty, paths: flavour.paths } };
  return {
    deps, run, writes, kills, events, lines,
    unsubscribed: () => unsubscribed,
    armed: () => timers.filter((t) => !t.cancelled && t.ms === STARTUP_LIVENESS_MS).length,
    emit: (data) => onData(data),
    exit: () => onExit(0, false),
    fire: async () => { for (const t of timers.filter((x) => !x.cancelled && x.ms === STARTUP_LIVENESS_MS)) { t.cancelled = true; t.fire(); } await settle(); },
    tick: (once = false) => {
      if (once) { for (const t of timers.filter((x) => !x.cancelled && x.ms !== STARTUP_LIVENESS_MS)) { t.cancelled = true; t.fire(); } return; }
      for (let due = timers.filter((x) => !x.cancelled && x.ms !== STARTUP_LIVENESS_MS); due.length > 0; due = timers.filter((x) => !x.cancelled && x.ms !== STARTUP_LIVENESS_MS)) {
        for (const t of due) { t.cancelled = true; t.fire(); }
      }
    },
    seen: () => { worker = { seenAt: SIGN_OF_LIFE }; },
    freed: () => { worker = undefined; },
  };
}

test('the trust screens Claude Code 2.1.358 reworded, a folder\'s and a worktree\'s, are answered with Down then Enter once both options are drawn', () => {
  for (const [name, chunks] of [['folder', REWORDED_CHUNKS], ['repository', REPOSITORY_CHUNKS]] as const) {
    const r = rig();
    watchStartup(r.deps, r.run);
    r.emit(chunks[0]);
    r.tick();
    assert.deepEqual(r.writes, [], `${name}: one option so far`);
    r.emit(chunks[1]);
    r.tick();
    assert.deepEqual(r.writes, PICK_YES, name);
  }
});

test('a Claude run whose screen shows the trust prompt, in two chunks with escapes, gets Down then Enter once the output settles; later output with the same words writes nothing (#1083)', () => {
  for (const flavour of FLAVOURS) {
    const r = rig('claude', flavour);
    watchStartup(r.deps, r.run);
    r.emit(TRUST_CHUNKS[0]);
    r.tick();
    assert.deepEqual(r.writes, [], `${flavour.name}: no option so far`);
    r.emit(TRUST_CHUNKS[1]);
    assert.deepEqual(r.writes, [], `${flavour.name}: nothing while the screen may still be drawing`);
    r.tick();
    assert.deepEqual(r.writes, PICK_YES, flavour.name);
    r.emit(TRUST_CHUNKS.join(''));
    r.tick();
    assert.deepEqual(r.writes, PICK_YES, `${flavour.name}: answered once`);
    assert.deepEqual(r.lines, [`INFO benchmark: answered the folder-trust screen run=${RUN} cwd=${flavour.inside}`]);
  }
});

test('a layout with "Yes" first under the cursor gets Enter alone (#1083)', () => {
  const r = rig();
  watchStartup(r.deps, r.run);
  r.emit(YES_FIRST);
  r.tick();
  assert.deepEqual(r.writes, ['\r']);
});

test('the run getting its first hook between Down and Enter stops the Enter: it would send a turn (#1083)', () => {
  const r = rig();
  watchStartup(r.deps, r.run);
  r.emit(TRUST_CHUNKS.join(''));
  r.tick(true);
  assert.deepEqual(r.writes, ['\x1b[B']);
  r.seen();
  r.tick();
  assert.deepEqual(r.writes, ['\x1b[B']);
});

test('output that keeps coming restarts the wait: the answer goes once, after the last chunk (#1083)', () => {
  const r = rig();
  watchStartup(r.deps, r.run);
  r.emit(TRUST_CHUNKS.join(''));
  r.emit('\x1b[>0q');
  r.tick();
  assert.deepEqual(r.writes, PICK_YES);
});

test('the run exiting before the output settles cancels the answer (#1083)', () => {
  const r = rig();
  watchStartup(r.deps, r.run);
  r.emit(TRUST_CHUNKS.join(''));
  r.exit();
  r.tick();
  assert.deepEqual(r.writes, []);
});

test('the prompt in the scrollback the subscribe replays first is answered too (#1083)', () => {
  const r = rig();
  const subscribe = r.run.machine.pty.subscribe;
  const replaying: StartupRun = { ...r.run, machine: { ...r.run.machine, pty: { ...r.run.machine.pty, subscribe: (ptyId, onData, onExit) => {
    const unsubscribe = subscribe(ptyId, onData, onExit);
    onData(TRUST_CHUNKS.join(''));
    return unsubscribe;
  } } } };
  watchStartup(r.deps, replaying);
  r.tick();
  assert.deepEqual(r.writes, PICK_YES);
});

test('once the run has a seenAt, or no worker holds it, output with the trust phrases writes nothing (#1083)', () => {
  const seen = rig();
  watchStartup(seen.deps, seen.run);
  seen.seen();
  seen.emit(TRUST_CHUNKS.join(''));
  seen.tick();
  assert.deepEqual(seen.writes, [], 'a running session may show the words legitimately: an Enter would send a turn');
  const freed = rig();
  watchStartup(freed.deps, freed.run);
  freed.freed();
  freed.emit(TRUST_CHUNKS.join(''));
  freed.tick();
  assert.deepEqual(freed.writes, []);
});

test('a cwd outside the trust root, a sibling sharing its prefix included, is never answered, in either path flavour (#1083)', () => {
  for (const flavour of FLAVOURS) {
    for (const cwd of [flavour.sibling, flavour.paths.join(flavour.root, '..', 'runs', 'tok')]) {
      const r = rig('claude', flavour, cwd);
      watchStartup(r.deps, r.run);
      r.emit(TRUST_CHUNKS.join(''));
      r.tick();
      assert.deepEqual(r.writes, [], `${flavour.name}: ${cwd}`);
    }
  }
});

test('a Codex or Copilot run is never answered (#1083)', () => {
  for (const agent of ['codex', 'copilot'] as const) {
    const r = rig(agent);
    watchStartup(r.deps, r.run);
    r.emit(TRUST_CHUNKS.join(''));
    r.tick();
    assert.deepEqual(r.writes, [], agent);
  }
});

test('output with only one of the two phrases is not answered (#1083)', () => {
  const first = rig();
  watchStartup(first.deps, first.run);
  first.emit('No, exit\r\n');
  first.tick();
  const second = rig();
  watchStartup(second.deps, second.run);
  second.emit('1. Yes, I trust this folder\r\n');
  second.tick();
  assert.deepEqual([...first.writes, ...second.writes], []);
});

test('only the last SCREEN_TAIL_CHARS of the output are matched: a phrase that scrolled out of the tail no longer counts (#1083)', () => {
  const r = rig();
  watchStartup(r.deps, r.run);
  r.emit('No, exit');
  r.tick();
  r.emit('x'.repeat(SCREEN_TAIL_CHARS));
  r.tick();
  r.emit('Yes, I trust this folder');
  r.tick();
  assert.deepEqual(r.writes, []);
});

test('with no seenAt after STARTUP_LIVENESS_MS, spawnFailed is dispatched with the message, the pty killed and a warn line written, for any agent (#1083)', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const r = rig(agent);
    watchStartup(r.deps, r.run);
    await r.fire();
    assert.deepEqual(r.events, [{ type: 'spawnFailed', ptyId: RUN, message: 'no sign of life 5 min after launch: a startup screen may be waiting' }], agent);
    assert.deepEqual(r.kills, [RUN], agent);
    assert.deepEqual(r.lines, [`WARN benchmark: no sign of life run=${RUN} 5 min after launch`], agent);
    r.emit(TRUST_CHUNKS.join(''));
    r.tick();
    assert.deepEqual(r.writes, [], `${agent}: the watch ends with the guard`);
  }
});

test('with a seenAt, or no worker, when the guard fires, nothing happens; an exit before then cancels the timer and ends the watch (#1083)', async () => {
  const seen = rig();
  watchStartup(seen.deps, seen.run);
  seen.seen();
  await seen.fire();
  const freed = rig();
  watchStartup(freed.deps, freed.run);
  freed.freed();
  await freed.fire();
  assert.deepEqual([...seen.events, ...freed.events, ...seen.kills, ...freed.kills], []);
  const exited = rig();
  watchStartup(exited.deps, exited.run);
  assert.equal(exited.armed(), 1);
  exited.exit();
  assert.equal(exited.armed(), 0);
  assert.equal(exited.unsubscribed(), 1);
});

test('a pty the machine does not know arms no timer (#1083)', () => {
  const r = rig();
  const unknown: StartupRun = { ...r.run, machine: { ...r.run.machine, pty: { ...r.run.machine.pty, subscribe: () => undefined } } };
  watchStartup(r.deps, unknown);
  assert.equal(r.armed(), 0);
});

test('a pty that already ended, whose subscribe reports the exit before it returns, arms no timer (#1083)', () => {
  const r = rig();
  const ended: StartupRun = { ...r.run, machine: { ...r.run.machine, pty: { ...r.run.machine.pty, subscribe: (_id, _data, exit) => { exit(0, false); return () => undefined; } } } };
  watchStartup(r.deps, ended);
  assert.equal(r.armed(), 0);
});

// A run home as runHome() lays it out, relative so the host's node:path joins it on every OS
const RUN_HOME = path.join('h', 'benchmark', 'e1', 'runs', 'tok12345');
const modeOf = (frozen: boolean): RunMode => ({
  marker: { experiment: { id: 'e1', name: 'E1' }, arm: { letter: 'A', name: 'baseline' }, round: 1, pairs: 1, token: 'tok12345', frozen },
  recorder: { record: async () => undefined, recordInput: async () => undefined, list: async () => [] },
  home: RUN_HOME,
});

test('runClone is the experiment\'s clone beside the run home\'s runs/ (#1083)', () => {
  assert.equal(runClone(RUN_HOME), path.join('h', 'benchmark', 'e1', 'clone'));
});

test('startupGuard answers no guard for a normal Hive or a frozen run, and a live run\'s guard trusts only its experiment\'s clone (#1083)', () => {
  const r = rig();
  assert.equal(startupGuard(undefined, r.deps), undefined, 'a normal Hive\'s workers are unchanged');
  assert.equal(startupGuard(modeOf(true), r.deps), undefined, 'a frozen run starts no worker');
  const guard = startupGuard(modeOf(false), r.deps);
  assert.ok(guard);
  const machine = { ...r.run.machine, paths: path };
  guard({ ptyId: RUN, agent: 'claude', cwd: path.join(RUN_HOME, 'work'), machine });
  r.emit(TRUST_CHUNKS.join(''));
  r.tick();
  assert.deepEqual(r.writes, [], 'the run home itself is not where a worker runs');
  guard({ ptyId: RUN, agent: 'claude', cwd: path.join(runClone(RUN_HOME), '.hive', 'worktrees', 'hive-1-task'), machine });
  r.emit(TRUST_CHUNKS.join(''));
  r.tick();
  assert.deepEqual(r.writes, PICK_YES);
});
