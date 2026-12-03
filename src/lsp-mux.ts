// The LSP mux's pure core (F5F62API-1): Claude Code starts one server per extension, so the checkers ride behind the language's server.
// This module is pure; lsp-mux-main.ts owns the processes and the streams.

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
