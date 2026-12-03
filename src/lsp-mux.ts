// The LSP mux's pure core (F5F62API-1): Claude Code starts one server per extension, so the checkers ride behind the language's server.
// This module is pure; lsp-mux-main.ts owns the processes and the streams.
import { answerServerRequest } from './lsp-answers.js';

export const PRIMARY = 0;
const FULL = 1; // TextDocumentSyncKind.Full: a full-text change is valid for every server, so no per-server sync translation
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The primary's initialize result, its sync forced to Full for every server behind the mux; its other capabilities stay. */
export function fullSync(result: unknown): unknown {
  if (!isRecord(result) || !isRecord(result.capabilities)) return result;
  const prior = result.capabilities.textDocumentSync;
  const save = isRecord(prior) && isRecord(prior.save) && prior.save.includeText === true ? { includeText: true } : true;
  return { ...result, capabilities: { ...result.capabilities, textDocumentSync: { openClose: true, change: FULL, save } } };
}

// Without textDocument.diagnostic a checker pushes; initializationOptions are the primary's, meaningless to a checker
export function secondaryInit(params: unknown): Record<string, unknown> {
  const { initializationOptions: _primary, ...rest } = isRecord(params) ? params : {};
  const capabilities = isRecord(rest.capabilities) ? rest.capabilities : {};
  const { diagnostic: _pull, ...textDocument } = isRecord(capabilities.textDocument) ? capabilities.textDocument : {};
  return { ...rest, capabilities: { ...capabilities, textDocument } };
}

// The worker tells a type error from a lint rule by its source
export function mergeDiagnostics(lists: readonly (readonly unknown[] | undefined)[], names: readonly string[]): unknown[] {
  return lists.flatMap((list, index) => (list ?? []).map((d) =>
    (index === PRIMARY || !isRecord(d) || (typeof d.source === 'string' && d.source !== '') ? d : { ...d, source: names[index - 1] })));
}

type Id = string | number;
interface Message { id?: Id | null; method?: string; params?: unknown; result?: unknown; error?: unknown }
type Request = Message & { id: Id; method: string };
type Notification = Message & { method: string };
export interface MuxSecondary { id: string; configuration?: unknown }
export interface MuxDeps {
  root: string; // the worktree: what a secondary's workspace/workspaceFolders gets
  secondaries: readonly MuxSecondary[]; // process i + 1, in the manifest's order; 0 is the primary
  send(index: number, message: object): void;
  toClient(message: object): void;
  log(line: string): void;
  end(): void; // the primary is gone
  kill(index: number): void; // a process that must go now: a hung checker ignores exit
  initTimeoutMs?: number; // how long a secondary may take to answer initialize before it is dropped; a test passes a short one
}
export const INIT_TIMEOUT_MS = 30_000; // a checker that never answers would otherwise queue every document notification for the whole session
export interface Mux { fromClient(message: unknown): void; fromProcess(index: number, message: unknown): void; gone(index: number): void }

export const MUX_INIT_ID = 'hive-mux-initialize';
export const MUX_SHUTDOWN_ID = 'hive-mux-shutdown';
// The notifications that keep a checker's view of the files and its config equal to the language server's
const BROADCAST: ReadonlySet<string> = new Set(['textDocument/didOpen', 'textDocument/didChange', 'textDocument/didSave', 'textDocument/didClose',
  'workspace/didChangeWatchedFiles', 'workspace/didChangeConfiguration']);
interface Secondary { readonly isReady: boolean; readonly isGone: boolean; readonly queue: readonly object[] }
const hasId = (m: Message): m is Message & { id: Id } => m.id !== undefined && m.id !== null;

// A class only so each method stays small; its state is replaced, never mutated in place
class Multiplexer implements Mux {
  private secondaries: readonly Secondary[];
  private initId?: Id;
  private isEnded = false;
  private lists: ReadonlyMap<string, readonly (readonly unknown[] | undefined)[]> = new Map(); // uri → each process's latest list, 0 the primary's
  private versions: ReadonlyMap<string, number> = new Map(); // uri → the primary's last version
  private closed: ReadonlySet<string> = new Set(); // a server's trailing publish after didClose would recreate the row the close just dropped
  constructor(private readonly deps: MuxDeps) {
    this.secondaries = deps.secondaries.map(() => ({ isReady: false, isGone: false, queue: [] }));
  }

  fromClient(raw: unknown): void {
    if (!isRecord(raw)) return;
    const m: Message = raw;
    if (typeof m.method !== 'string') this.deps.send(PRIMARY, m); // the client's answer to a primary's request
    else if (hasId(m)) this.request(m as Request);
    else this.notify(m as Notification);
  }

  fromProcess(index: number, raw: unknown): void {
    if (!isRecord(raw)) return;
    const m: Message = raw;
    if (index === PRIMARY) this.fromPrimary(m);
    else this.fromSecondary(index, m);
  }

  gone(index: number): void {
    if (index === PRIMARY) {
      if (this.isEnded) return;
      this.isEnded = true;
      this.deps.end();
    } else if (!this.secondaries[index - 1].isGone) {
      this.deps.log(`${this.deps.secondaries[index - 1].id} stopped: its diagnostics are cleared`);
      this.drop(index);
    }
  }

  private fromPrimary(m: Message): void {
    if (m.method === 'textDocument/publishDiagnostics') {
      this.record(PRIMARY, m.params);
      return;
    }
    const isInit = hasId(m) && m.id === this.initId && m.error === undefined && m.method === undefined;
    if (isInit) this.initId = undefined; // answered: a later response with this id is not an initialize's
    this.deps.toClient(isInit ? { ...m, result: fullSync(m.result) } : m);
  }

  // Everything a checker says is the mux's business, never the client's: only its diagnostics are kept
  private fromSecondary(index: number, m: Message): void {
    if (this.secondaries[index - 1].isGone) return; // a late answer of a dropped checker must not revive it
    if (m.method === undefined) {
      if (m.id !== MUX_INIT_ID) return; // e.g. the shutdown answer
      if (m.error === undefined) this.ready(index);
      else this.refused(index);
    } else if (hasId(m)) {
      const { configuration } = this.deps.secondaries[index - 1];
      this.deps.send(index, answerServerRequest(m.id, m.method, m.params, this.deps.root, configuration ?? null));
    } else if (m.method === 'textDocument/publishDiagnostics') this.record(index, m.params);
  }

  private record(index: number, params: unknown): void {
    if (!isRecord(params) || typeof params.uri !== 'string' || !Array.isArray(params.diagnostics)) return;
    const { uri, diagnostics } = params;
    if (this.closed.has(uri)) return;
    if (index === PRIMARY && typeof params.version === 'number') this.versions = new Map(this.versions).set(uri, params.version);
    const row = this.lists.get(uri) ?? Array.from({ length: this.secondaries.length + 1 }, () => undefined);
    this.lists = new Map(this.lists).set(uri, row.map((list, i) => (i === index ? diagnostics : list)));
    this.publish(uri);
  }

  // A closed file's findings must not come back stale on a reopen, and the maps must not grow with every file ever opened
  private forget(uri: string): void {
    this.closed = new Set(this.closed).add(uri);
    this.lists = new Map([...this.lists].filter(([key]) => key !== uri));
    this.versions = new Map([...this.versions].filter(([key]) => key !== uri));
  }

  private publish(uri: string): void {
    const version = this.versions.get(uri);
    const names = this.deps.secondaries.map((s) => s.id);
    this.deps.toClient({ method: 'textDocument/publishDiagnostics',
      params: { uri, ...(version === undefined ? {} : { version }), diagnostics: mergeDiagnostics(this.lists.get(uri) ?? [], names) } });
  }

  // A checker that cannot run must not leave its last findings standing: they would never be refreshed
  private drop(index: number): void {
    this.patch(index, { isGone: true, queue: [] });
    for (const [uri, row] of this.lists) {
      if (row[index] === undefined) continue;
      this.lists = new Map(this.lists).set(uri, row.map((list, i) => (i === index ? undefined : list)));
      this.publish(uri);
    }
  }

  private refused(index: number): void {
    this.deps.log(`${this.deps.secondaries[index - 1].id} refused initialize: dropped`);
    this.deps.send(index, { method: 'exit' });
    this.deps.kill(index);
    this.drop(index);
  }

  private request(m: Request): void {
    this.deps.send(PRIMARY, m);
    if (m.method === 'initialize') {
      this.initId = m.id;
      this.each((i) => {
        this.deps.send(i, { id: MUX_INIT_ID, method: 'initialize', params: secondaryInit(m.params) });
        this.timeInit(i);
      });
    } else if (m.method === 'shutdown') this.each((i) => this.deps.send(i, { id: MUX_SHUTDOWN_ID, method: 'shutdown' }));
  }

  // unref'd: a pending timer must never keep the mux alive once its children are gone
  private timeInit(index: number): void {
    const timer = setTimeout(() => {
      const s = this.secondaries[index - 1];
      if (!s.isReady && !s.isGone) this.refused(index);
    }, this.deps.initTimeoutMs ?? INIT_TIMEOUT_MS);
    timer.unref();
  }

  private notify(m: Notification): void {
    this.deps.send(PRIMARY, m);
    this.track(m);
    if (m.method === 'exit') this.each((i) => this.deps.send(i, m)); // never queued: a secondary still starting must end too
    else if (BROADCAST.has(m.method)) this.each((i) => this.toSecondary(i, m));
  }

  private track(m: Notification): void {
    const td = isRecord(m.params) ? m.params.textDocument : undefined;
    const uri = isRecord(td) ? td.uri : undefined;
    if (typeof uri !== 'string') return;
    if (m.method === 'textDocument/didClose') this.forget(uri);
    else if (m.method === 'textDocument/didOpen') this.closed = new Set([...this.closed].filter((u) => u !== uri));
  }

  private toSecondary(index: number, message: object): void {
    const s = this.secondaries[index - 1];
    if (s.isReady) this.deps.send(index, message);
    else this.patch(index, { queue: [...s.queue, message] });
  }

  private ready(index: number): void {
    const { queue } = this.secondaries[index - 1];
    this.patch(index, { isReady: true, queue: [] });
    this.deps.send(index, { method: 'initialized', params: {} });
    for (const message of queue) this.deps.send(index, message);
  }

  private each(f: (index: number) => void): void { this.secondaries.forEach((s, i) => { if (!s.isGone) f(i + 1); }); }
  private patch(index: number, change: Partial<Secondary>): void { this.secondaries = this.secondaries.map((s, i) => (i === index - 1 ? { ...s, ...change } : s)); }
}

export const createMux = (deps: MuxDeps): Mux => new Multiplexer(deps);
