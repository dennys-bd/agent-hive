// The language servers of a run in the real distro (#1348): the distro's npm installs the real TypeScript server through the Hive's installer,
// a run starts, and the entry its plugin names answers a definition. It needs the public npm registry: a stub server would prove nothing.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createEditorMachines } from '../../src/editor-machines.js';
import { createDecoder, frame } from '../../src/lsp-framing.js';
import { fileUri } from '../../src/lsp-uri.js';
import type { Machine } from '../../src/machine.js';
import type { EditorInstallEvent } from '../../src/types.js';
import { tempDir } from '../temp-dir.js';
import { bootHive, distroWorkspace } from './hive-rig.js';
import { DISTRO, hiveFolderOf, type RealWsl, realWsl, within } from './real-wsl.js';

// Together under the lane's 300 s a test (scripts/test-wsl.mjs), so a slow step fails by its own name with the log beside it
const INSTALL_MS = 90_000;
const START_MS = 120_000;
const ANSWER_MS = 30_000;
const FILE_MAX = 64 * 1024;
const LOG_TAIL = 60;
const SERVER = 'typescript-language-server';
const SOURCE = 'const answer = 42;\nexport const twice = answer * 2;\n';
const USE = { line: 1, character: 21 }; // `answer` in the second line; its definition is in the first

interface Entry { command: string; args: string[]; env: Record<string, string> }
interface Message { id?: number; method?: string; result?: unknown; error?: unknown }

async function installServer(t: TestContext, rig: RealWsl): Promise<void> {
  const { machine } = rig;
  rig.removeAfter(machine.paths.join(await hiveFolderOf(machine), 'editor', 'servers', SERVER));
  const events: EditorInstallEvent[] = [];
  const editors = createEditorMachines({
    local: { home: await tempDir(t, 'lane-editor-') }, machines: { local: machine, for: () => machine },
    check: async () => undefined, onState: (event) => events.push(event), stopServer: async () => undefined,
  });
  const installer = await editors.at(`wsl:${DISTRO}`);
  assert.ok('act' in installer, JSON.stringify(installer));
  await installer.act({ kind: 'server', id: SERVER }, 'install');
  const last = (): EditorInstallEvent['state'] | undefined => events.at(-1)?.state;
  await within(INSTALL_MS, async () => last() !== undefined && last()?.state !== 'installing', 'the install', () => JSON.stringify(last()));
  assert.equal(last()?.state, 'installed', JSON.stringify(last()));
}

// The entry as Claude Code starts it: its command and args in the worktree, its env over the run's, LSP over stdio
async function definitionOf(t: TestContext, machine: Machine, entry: Entry, worktree: string, uri: string): Promise<unknown> {
  const { path, homedir } = machine.info();
  const child = machine.process(entry.command, entry.args, { cwd: worktree, env: { PATH: path, HOME: homedir, ...entry.env } });
  t.after(() => { child.kill(); });
  const got: Message[] = [];
  let log = '';
  child.stdout.on('data', createDecoder((message) => { got.push(message as Message); }, (reason) => { log += `${reason}\n`; }));
  child.stderr.on('data', (chunk: Buffer) => { log += chunk.toString('utf8'); });
  child.on('close', (code) => { log += `closed with ${code}\n`; });
  const send = (message: object): void => { child.stdin.write(frame({ jsonrpc: '2.0', ...message })); };
  const request = async (id: number, method: string, params: object): Promise<unknown> => {
    const isAnswer = (m: Message): boolean => m.id === id && m.method === undefined; // the server's own requests have ids too
    send({ id, method, params });
    await within(ANSWER_MS, async () => got.some(isAnswer), `the answer to ${method}`, () => log);
    const answer = got.find(isAnswer);
    assert.equal(answer?.error, undefined, `${method}: ${JSON.stringify(answer?.error)}\n${log}`); // the lane's log is all there is to read
    return answer?.result;
  };
  await request(1, 'initialize', { processId: null, rootUri: fileUri(worktree), capabilities: {} });
  send({ method: 'initialized', params: {} });
  send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'typescript', version: 1, text: SOURCE } } });
  return request(2, 'textDocument/definition', { textDocument: { uri }, position: USE });
}

test('a run in the distro gets the TypeScript server installed there, behind the mux, and it answers a definition (#1348)', async (t) => {
  const rig = realWsl(t);
  const repo = await distroWorkspace(rig);
  await installServer(t, rig);
  const hive = await bootHive(t, repo);
  // on WSL 1 the lane's first helper holds the relay port: a new one repeats the run's hooks to this Hive (workspace.test.ts)
  const machine = rig.reopen(() => Number(new URL(hive.base).port));
  const explain = (): string => hive.lines.slice(-LOG_TAIL).join('\n');
  const worktreeNow = (): string | undefined => hive.server.getState()?.activities.find((a) => a.kind === 'task')?.worktree;
  // the worktree is known at the run's SessionStart, so its files are written; they go with the run, which stays up until the server closes
  await within(START_MS, async () => worktreeNow() !== undefined, 'the run\'s first hook', explain);
  const worktree = worktreeNow()!;
  const ptyId = hive.server.getState()?.workers.find((w) => w.runId !== undefined)?.runId;
  assert.ok(ptyId !== undefined, 'the task\'s run');
  const folder = await hiveFolderOf(machine);
  const plugin = machine.paths.join(folder, 'runs', ptyId, 'lsp');
  const entries = JSON.parse(await machine.fs.readFile(machine.paths.join(plugin, '.lsp.json'), { maxBytes: FILE_MAX, encoding: 'utf8' })) as Record<string, Entry>;
  const entry = entries[SERVER];
  assert.ok(entry !== undefined, JSON.stringify(entries));
  assert.deepEqual(entry.args, [machine.paths.join(folder, 'lsp-mux.mjs'), machine.paths.join(plugin, `mux-${SERVER}.json`)], 'every checker is on by default');
  const file = machine.paths.join(worktree, 'twice.ts');
  await machine.fs.writeFile(file, SOURCE);
  const answer = await definitionOf(t, machine, entry, worktree, fileUri(file));
  const [found] = [answer].flat() as { uri: string; range: { start: { line: number } } }[]; // one Location or a list of them
  assert.deepEqual([found?.uri, found?.range.start.line], [fileUri(file), 0], JSON.stringify(answer));
});
