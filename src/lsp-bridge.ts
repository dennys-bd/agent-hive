// What Claude Code's LSP tool runs in place of a language server (F5F62API-2): LSP over stdio on one side, the Hive's worker route
// (/ptys/:pty/lsp/:server) on the other, so the worker shares the LSP host's process with the editor pane. Run as
// `node lsp-bridge.js <server> <binary>` with HIVE_PORT, HIVE_PTY_ID and HIVE_SECRET_FILE in its env.
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { readSecretFile } from './daemon-files.js';
import { createDecoder, frame } from './lsp-framing.js';
import { SECRET_HEADER } from './secret.js';

export interface BridgeIo { stdin: Readable; stdout: Writable; stderr: Writable }

export const USAGE_EXIT = 2;
const USAGE = 'usage: lsp-bridge <server> <binary> (env: HIVE_PORT, HIVE_PTY_ID, HIVE_SECRET_FILE)\n';
const NORMAL_CLOSE = 1000;

/** Claude Code's LSP over stdio to the Hive's LSP host (F5F62API-2); resolves to the exit code. */
export function runBridge(argv: readonly string[], env: NodeJS.ProcessEnv, io: BridgeIo): Promise<number> {
  const [server, binary] = argv;
  const { HIVE_PORT: port, HIVE_PTY_ID: pty, HIVE_SECRET_FILE: secretFile } = env;
  if (!server || !binary || !port || !pty || !secretFile) {
    io.stderr.write(USAGE);
    return Promise.resolve(USAGE_EXIT);
  }
  // the file holds the header line curl reads with -H @file; the secret itself is never put in argv, a log line or stderr
  const secret = readSecretFile(secretFile);
  if (secret === undefined) {
    io.stderr.write('language server closed: no Hive secret\n');
    return Promise.resolve(1);
  }
  const enc = encodeURIComponent;
  // ws takes no proxy unless given an agent, so this never leaves the loopback
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ptys/${enc(pty)}/lsp/${enc(server)}?bin=${enc(binary)}`, { headers: { [SECRET_HEADER]: secret } });
  return new Promise<number>((done) => {
    let isEnded = false;
    let isHello = true;
    let failure = ''; // err.message never holds the header
    // Claude Code's LSP "exit" ends the session: the host is shared, so it is not forwarded, and stdin's end is not awaited
    const send = (m: unknown): void => {
      if (typeof m === 'object' && m !== null && 'method' in m && m.method === 'exit') { isEnded = true; ws.close(NORMAL_CLOSE); return; }
      ws.send(JSON.stringify(m));
    };
    const startReading = (): void => {
      io.stdin.on('data', createDecoder(
        send,
        (reason) => { io.stderr.write(`${reason}\n`); },
        (reason) => { io.stderr.write(`${reason}\n`); ws.close(NORMAL_CLOSE); },
      ));
      io.stdin.on('end', () => { isEnded = true; ws.close(NORMAL_CLOSE); });
    };
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      // The hello is sent once the host has attached its own message listener (after an async resolve), so it is the first moment a
      // frame of ours is not dropped; stdin stays paused until then, not until the socket's open.
      if (isHello) { isHello = false; startReading(); return; } // the hello describes the run; Claude Code expects none
      try {
        io.stdout.write(frame(JSON.parse(raw.toString()) as object));
      } catch {
        io.stderr.write('a frame from the Hive that is not JSON\n');
      }
    });
    ws.on('error', (err) => { failure = err.message; });
    ws.on('close', (code, reason) => {
      if (!isEnded) io.stderr.write(`language server closed: ${code} ${reason.toString() || failure}\n`);
      done(isEnded || code === NORMAL_CLOSE ? 0 : 1);
    });
  });
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  // no process.exit: the stdout and stderr pipes flush before Node exits
  process.exitCode = await runBridge(process.argv.slice(2), process.env, process);
  process.stdin.destroy(); // the socket is closed: nothing else keeps the loop alive
}
