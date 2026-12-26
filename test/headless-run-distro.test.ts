import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runners } from '../src/agents/registry.js';
import { type HeadlessInput, runHeadless } from '../src/headless-run.js';
import { type Machine, MachineError } from '../src/machine.js';
import { type AgentId, EDITOR_FILE_MAX } from '../src/types.js';
import { claudeAnswer, headlessDistro, RUN_DIR } from './fake-headless-distro.js';
import { fakeMachine } from './fake-machine.js';
import { copilotOnMachine, NO_ACCOUNTS } from './fixtures/accounts.js';

const PATH = '/opt/bin:/usr/bin:/home/u/.local/bin'; // no Windows drive, and the folder an agent's installer uses
const SCHEMA = '{"type":"object"}';
const input = (agent: AgentId, machine: Machine, signal = new AbortController().signal): HeadlessInput => ({ agent, prompt: 'the prompt', schema: { type: 'object' }, signal, machine });
const DEPS = { account: NO_ACCOUNTS, env: { PATH: '/host/bin', OF_THE_HOST: 'yes' } };
const gone = (): never => { throw new MachineError('the link closed', { code: MachineError.UNAVAILABLE, reason: 'link_closed' }); };

test('a claude run on a distro goes through its machine: the prompt on stdin, the schema in a folder there, which goes (#1333)', async (t) => {
  t.mock.method(runners.claude, 'accountEnv', async () => ({ env: { OF_THE_ACCOUNT: '1' } }));
  const d = headlessDistro({ result: { stdout: claudeAnswer({ text: 'x' }) } });
  assert.deepEqual(await runHeadless(input('claude', d.machine), DEPS), { answer: '{"text":"x"}' });
  assert.equal(d.runs.length, 1);
  const [{ command, cwd, env, input: stdin, timeoutMs, maxBytes }] = d.runs;
  assert.deepEqual({ command, cwd, stdin, timeoutMs, maxBytes }, { command: 'claude', cwd: RUN_DIR, stdin: 'the prompt', timeoutMs: 180_000, maxBytes: EDITOR_FILE_MAX });
  assert.deepEqual(env, { PATH, OF_THE_ACCOUNT: '1' }, 'nothing of the host crosses');
  assert.deepEqual(d.written, [{ path: `${RUN_DIR}/schema.json`, text: SCHEMA, mode: 0o600 }]);
  assert.deepEqual(d.removed, [RUN_DIR]);
});

test('a codex run on a distro names its files with the distro\'s paths and answers from the file it wrote there (#1333)', async () => {
  const d = headlessDistro({ answerFile: () => '{"text":"x"}' });
  assert.deepEqual(await runHeadless(input('codex', d.machine), DEPS), { answer: '{"text":"x"}' });
  const [{ command, args }] = d.runs;
  assert.equal(command, 'codex');
  for (const file of ['schema.json', 'answer.txt']) assert.ok(args.includes(`${RUN_DIR}/${file}`), args.join(' '));
});

test('a copilot run on a distro has its home inside the run\'s folder there (#1333)', async (t) => {
  copilotOnMachine(t);
  const d = headlessDistro({ result: { stdout: Buffer.from('{"text":"x"}') } });
  assert.deepEqual(await runHeadless(input('copilot', d.machine), DEPS), { answer: '{"text":"x"}' });
  assert.deepEqual(d.runs[0].env, { PATH, COPILOT_HOME: `${RUN_DIR}/copilot-home`, COPILOT_AUTO_UPDATE: 'false', COPILOT_ALLOW_ALL: '' });
});

test('a failed and a cancelled run on a distro say why, and the folder goes (#1333)', async () => {
  for (const failure of ['exit code 1', 'cancelled']) {
    const d = headlessDistro({ result: { code: 1, stderr: 'boom', failure } });
    assert.deepEqual(await runHeadless(input('claude', d.machine), DEPS), { failure, detail: 'boom' });
    assert.deepEqual(d.removed, [RUN_DIR]);
  }
});

test('the caller\'s signal reaches the distro\'s run (#1333)', async () => {
  const { signal } = new AbortController();
  const d = headlessDistro({ result: { stdout: claudeAnswer({}) } });
  await runHeadless(input('claude', d.machine, signal), DEPS);
  assert.equal(d.runs[0].signal, signal);
});

test('a folder that cannot be removed keeps the answer (#1333)', async () => {
  const d = headlessDistro({ result: { stdout: claudeAnswer({ text: 'x' }) }, rm: () => { throw new MachineError('EBUSY', { code: 'EBUSY' }); } });
  assert.deepEqual(await runHeadless(input('claude', d.machine), DEPS), { answer: '{"text":"x"}' });
});

test('a distro that goes away, in the run or before the answer is read, fails the run and is called no more: a cleanup would wake it (#1333)', async () => {
  const cases = [{ agent: 'claude' as const, d: headlessDistro({ onRun: gone }) }, { agent: 'codex' as const, d: headlessDistro({ answerFile: gone }) }];
  for (const { agent, d } of cases) {
    assert.deepEqual(await runHeadless(input(agent, d.machine), DEPS), { failure: 'machine unavailable', detail: 'the link closed' });
    assert.deepEqual(d.removed, []);
  }
});

test('a machine given as the local one runs as with none: on the host, never through its run (#1333)', async () => {
  const machine = fakeMachine({ run: () => assert.fail('the host run is runDetached') });
  const result = await runHeadless(input('codex', machine), { ...DEPS, platform: 'win32', isFile: () => false });
  assert.deepEqual(result, { failure: 'codex was not found', detail: '' });
});
