// What a failed read of a source's Settings route shows (#822, #1249): Jira's and ClickUp's routes answer the same 409 not-connected and
// 429 resetsAt, so their forms share it. Pure, so node:test checks it.

/** The copy is the UI's, never the server's message. */
export type SourceReadError = { kind: 'not-connected' } | { kind: 'rate-limited'; resetsAt: string } | { kind: 'failed' };

const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;

// parseJson's rejection carries the status and the body (api.ts); anything else, a network failure included, is failed
export function sourceReadError(err: unknown): SourceReadError {
  const { status, body } = (typeof err === 'object' && err !== null ? err : {}) as { status?: unknown; body?: { error?: unknown; resetsAt?: unknown } };
  if (status === HTTP_CONFLICT && body?.error === 'not-connected') return { kind: 'not-connected' };
  if (status === HTTP_TOO_MANY_REQUESTS) return { kind: 'rate-limited', resetsAt: typeof body?.resetsAt === 'string' ? body.resetsAt : '' };
  return { kind: 'failed' };
}
