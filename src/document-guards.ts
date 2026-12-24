import { isHttpsUrl } from './json-schemas.js';
import { isDate, isJsonObject } from './state-guards.js';
import { type ActivityRecord, DOCUMENT_KINDS, type DocumentCopy, type DocumentWrite, isCopiedKind } from './types.js';

// The validators of what a record keeps of its task's briefs and handoffs. state-guards.ts imports them back: only functions use either side.

/** Each document's copy (#1262); an entry of another kind, or with neither a comment nor a failure left, is dropped alone. */
export function savedCopies(value: unknown): Pick<ActivityRecord, 'copies'> {
  if (!isJsonObject(value)) return {};
  const copies = Object.entries(value).flatMap(([kind, copy]): [string, DocumentCopy][] => {
    if (!isCopiedKind(kind) || !isJsonObject(copy)) return [];
    const { commentId, url, failedAt, isDismissed } = copy;
    const kept: DocumentCopy = {
      ...(typeof commentId === 'string' && commentId !== '' ? { commentId, ...(isHttpsUrl(url) ? { url } : {}) } : {}), // #1315: it becomes a link
      ...(isDate(failedAt) ? { failedAt, ...(isDismissed === true ? { isDismissed } : {}) } : {}),
    };
    return Object.keys(kept).length === 0 ? [] : [[kind, kept]];
  });
  return copies.length === 0 ? {} : { copies: Object.fromEntries(copies) };
}

/** Each document's stage and time (#1315); an entry of another kind or with no valid time is dropped alone, and so is a stage that is no name. */
export function savedDocuments(value: unknown): Pick<ActivityRecord, 'documents'> {
  if (!isJsonObject(value)) return {};
  const documents = Object.entries(value).flatMap(([kind, write]): [string, DocumentWrite][] => {
    if (!(DOCUMENT_KINDS as readonly string[]).includes(kind) || !isJsonObject(write)) return [];
    const { stage, at } = write;
    return isDate(at) ? [[kind, { ...(typeof stage === 'string' && stage !== '' ? { stage } : {}), at }]] : [];
  });
  return documents.length === 0 ? {} : { documents: Object.fromEntries(documents) };
}
