// A run's pty in the daemon as an xterm sees it (#251), shared by the main window's panel tabs (PtyTab.tsx) and a detached run's window
// (terminal.ts, #252), over one WebSocket (#407): output in, keys and sizes out. A WebSocket sits outside Chromium's 6-per-host HTTP pool,
// which a stream and two POSTs per terminal used to exhaust, leaving every other fetch of the page waiting.
import type { Terminal } from '@xterm/xterm';
import { probeKeys } from '@/lib/key-probe';
import type { PtyMessage, TerminalSize } from '../../terminal-wire.js'; // what parsePtyMessage reads; type only, nothing of the daemon's reaches the bundle

// A drag's ResizeObserver ticks dozens of times; the shell redraws its prompt on every SIGWINCH, so it should see one per drag, not one per
// tick. #451
export const RESIZE_SETTLE_MS = 150;

// xterm's focus-in / focus-out reports (DECSET 1004), each emitted alone. claude drops a click that comes while it believes it is blurred or
// shortly after a focus-in, and in the Hive any click outside a terminal blurs it: the next click on one of claude's options was lost (#599).
// Never forwarded, claude always sees a focused terminal. Every pty goes through here, plain terminals too: a vim in one loses FocusGained,
// a smaller cost than a lost click. A key or a bracketed paste never equals one of them.
export const FOCUS_REPORTS: ReadonlySet<string> = new Set(['\x1b[I', '\x1b[O']); // exported for the key probe (#732)

// The socket's first frame is the replay (#831), the ring or an empty one. xterm answers the queries in it (device attributes, cursor
// position) as if they were typed, and a dead prompt's queries would type their replies into the running program. So from the first
// frame's write until xterm has parsed it, what onData emits is dropped. Writes parse in order, so a live frame that lands meanwhile is
// parsed after the callback and its queries are answered. A key typed in that window is lost: the API cannot tell it from a reply.
function replayGate(term: Terminal): { write(data: string): void; isReplaying(): boolean } {
  let replay: 'waiting' | 'parsing' | 'done' = 'waiting';
  return {
    write: (data) => {
      if (replay !== 'waiting') {
        term.write(data);
        return;
      }
      replay = 'parsing'; // before the write: xterm may parse it, and call back, inside write itself
      term.write(data, () => { replay = 'done'; });
    },
    isReplaying: () => replay === 'parsing',
  };
}

// What is sent before the socket opens waits for it, then goes in the order sent (#407)
function senderOf(socket: WebSocket): (message: PtyMessage) => void {
  let queued: string[] | undefined = []; // undefined once open
  socket.addEventListener('open', () => {
    const held = queued ?? [];
    queued = undefined;
    for (const text of held) socket.send(text);
  });
  return (message) => {
    const text = JSON.stringify(message);
    if (queued) queued = [...queued, text];
    else socket.send(text);
  };
}

// #389: a program redraws its whole screen only on SIGWINCH, and the host drops a grid the pty already has (#808). So a resize asks for a
// redraw on the connection's first post (the ring it replayed can start mid-frame) and whenever the grid changed since the last one sent
// (xterm reflowed what it held at its old grid). A repeat of the last grid, a plain tab switch, asks for none: a redraw flickers and can
// repeat the transcript in the scrollback.
function sizeSender(send: (message: PtyMessage) => void): (cols: number, rows: number) => void {
  let last: TerminalSize | undefined; // none until the first post
  return (cols, rows) => {
    const isNew = !(last?.cols === cols && last.rows === rows);
    last = { cols, rows };
    send(isNew ? { type: 'resize', cols, rows, redraw: true } : { type: 'resize', cols, rows });
  };
}

/** What connectPty hands its view (#808). postSize sends the xterm's grid now, past the debounce, dropping a resize still pending: a view
 * calls it on its first shown fit and whenever it becomes the one in front of the user. The host drops a grid the pty already has, unless
 * the post asks for a redraw: the connection's first, or one whose grid changed since its last (#389). */
export interface PtyConnection { disconnect(): void; postSize(): void }

/** Streams the run's scrollback, then its live output, into `term`. What xterm answers to the scrollback never reaches the pty (#831).
 * Its keys go over the socket as soon as they're typed; a resize is debounced (#451) so only the last grid of a drag, once it has been quiet for RESIZE_SETTLE_MS, goes out; the last resize of any viewer
 * wins. A key never waits behind a pending resize. What is sent before the socket opens waits for it. Any close the page did not ask for (the pty exited, the daemon refused
 * or dropped the socket) calls onExit, with whether any output came (#964): an internal pty dies with the daemon, so there is nothing to reconnect to. Returns the connection (#808):
 * its teardown, which drops any resize still pending, and postSize. Every batch of the dead-key probe (#732) goes out as a keys message, under the same replay gate as a key. */
export function connectPty(term: Terminal, ptyId: string, onExit: (hasOutput: boolean) => void): PtyConnection {
  const socket = new WebSocket(`ws://${location.host}/ptys/${encodeURIComponent(ptyId)}/pty`);
  const send = senderOf(socket);
  const sendSize = sizeSender(send);
  let stopped = false; // the teardown's own close is not the run's end
  let hasOutput = false; // the replay of a run whose output was not kept is one empty frame, or none (#964)
  const frames = replayGate(term);
  socket.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') return;
    if (event.data !== '') hasOutput = true;
    frames.write(event.data);
  });
  socket.addEventListener('close', () => {
    if (!stopped) onExit(hasOutput);
  });
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  const typed = term.onData((data) => {
    if (!frames.isReplaying() && !FOCUS_REPORTS.has(data)) send({ type: 'input', data });
  });
  // #732: the dead-key probe's batches follow the replay gate as keys do, so probeKeys never needs to know about the replay
  const stopProbe = probeKeys(term, (events) => {
    if (!frames.isReplaying()) send({ type: 'keys', events });
  });
  const dropPending = (): void => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = undefined;
  };
  const sized = term.onResize(({ cols, rows }) => {
    dropPending();
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined;
      sendSize(cols, rows);
    }, RESIZE_SETTLE_MS);
  });
  const postSize = (): void => {
    dropPending();
    sendSize(term.cols, term.rows);
  };
  const disconnect = (): void => {
    stopped = true;
    dropPending();
    socket.close();
    typed.dispose();
    sized.dispose();
    stopProbe();
  };
  return { disconnect, postSize };
}
