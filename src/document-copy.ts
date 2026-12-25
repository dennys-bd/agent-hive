import { copyOf, resultOf } from './activities.js';
import { taskWorkspace } from './config.js';
import type { Logger } from './log.js';
import { taskId as idOf } from './tasks.js';
import type { Config, CopiedKind, DocumentComment, HiveEvent, Source, SourceDocuments, State } from './types.js';

// A task's briefs and handoffs as comments on its item in the source (#1262): one per kind, edited when the document changes.

export interface CopyDeps {
  live(): { state: State; config: Pick<Config, 'comb'>; sources: ReadonlyMap<string, Pick<Source, 'documents'>> } | undefined;
  dispatch(event: HiveEvent): Promise<unknown>;
  retryOf(source: string, err: unknown): Promise<void>; // #812: a rate limit puts the source in backoff
  log: Pick<Logger, 'error'>;
  now?(): Date;
}
/** Never rejects: it runs behind a worker, and a failure is the state's to show. */
export type CopyDocument = (taskId: string, kind: CopiedKind) => Promise<void>;

interface Target { source: string; documents: SourceDocuments; text: string; commentId?: string }

// Read when the copy's turn comes, so the text is the newest and the comment the last copy's
function targetOf(live: NonNullable<ReturnType<CopyDeps['live']>>, taskId: string, kind: CopiedKind): Target | undefined {
  const { state, config, sources } = live;
  const task = state.tasks.find((t) => idOf(t) === taskId);
  const source = task?.item.source;
  const documents = source === undefined ? undefined : sources.get(source)?.documents;
  if (task === undefined || source === undefined || documents === undefined || taskWorkspace(config, task, state.tasks)?.copyDocuments !== true) return undefined;
  const text = resultOf(state, taskId)?.[kind];
  if (typeof text !== 'string' || text.trim() === '') return undefined;
  const { commentId } = copyOf(state, taskId, kind);
  return { source, documents, text, ...(commentId === undefined ? {} : { commentId }) };
}

// A crash between the create and its event leaves one duplicate, as a decomposition's write does
async function written({ documents, text, commentId }: Target, taskId: string): Promise<DocumentComment> {
  const edited = commentId === undefined ? undefined : await documents.edit(taskId, commentId, text);
  return edited ?? documents.create(taskId, text);
}

async function copyOnce(deps: CopyDeps, taskId: string, kind: CopiedKind): Promise<void> {
  const live = deps.live();
  if (live === undefined) return;
  const target = targetOf(live, taskId, kind);
  if (target === undefined) {
    // the switch went off, or the source lost its writes: nothing is left to try, so its failure goes
    if (copyOf(live.state, taskId, kind).failedAt !== undefined) await deps.dispatch({ type: 'documentCopyCleared', taskId, kind });
    return;
  }
  try {
    const { id, url } = await written(target, taskId);
    await deps.dispatch({ type: 'documentCopied', taskId, kind, commentId: id, url });
  } catch (err) {
    deps.log.error(`copy ${kind} of ${taskId}: ${err instanceof Error ? err.message : String(err)}`);
    await deps.retryOf(target.source, err);
    await deps.dispatch({ type: 'documentCopyFailed', taskId, kind, at: (deps.now?.() ?? new Date()).toISOString() });
  }
}

/** One queue per task, so two writes of one document never race to create two comments. */
export function documentCopier(deps: CopyDeps): CopyDocument {
  const queues = new Map<string, Promise<void>>();
  return (taskId, kind) => {
    const next = (queues.get(taskId) ?? Promise.resolve())
      .then(() => copyOnce(deps, taskId, kind))
      .catch((err: unknown) => deps.log.error(`copy ${kind} of ${taskId}: ${err instanceof Error ? err.message : String(err)}`));
    queues.set(taskId, next);
    return next.finally(() => { if (queues.get(taskId) === next) queues.delete(taskId); });
  };
}
