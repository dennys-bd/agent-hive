import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { resultOf } from './activities.js';
import { DOCUMENT_FIELDS, type DocumentFields, documentProblem, isRead, renderDocument } from './documents.js';
import { type Answer, livePtyId, type McpDeps, recorded, refuse, reply, resultProblem, taskResult, UNKNOWN_WORKER_MESSAGE, workerTask } from './mcp-kit.js';
import { taskId } from './tasks.js';
import { DOCUMENT_KINDS, type DocumentKind } from './types.js';

// hive_handoff (#1262): the briefs and handoffs of the worker's task, written whole or read. Its schema is the format, so it is out of mcp.ts with it.

const DESCRIPTION = 'Save or read a brief or a handoff of this task. A brief says what to do, before the work: kind brief, or designBrief for the screens; pass goal, in, out, '
  + 'decisions (each with its source), open and references. A handoff says what was done, after it: kind design (the screens), systemDesign (the diagrams) or handoff (the next '
  + 'stage\'s session); pass changed, decisions (each with its why), open and verified. Every one of them is required to save, [] for none; sections adds any other. A save replaces '
  + 'the whole document and the Hive writes its Markdown. With kind alone it answers the saved text. Never put a secret or a path of this machine in one.';

async function answer(deps: McpDeps, header: string | undefined, kind: DocumentKind, fields: DocumentFields): Promise<Answer> {
  const ptyId = livePtyId(deps, header);
  const held = ptyId === undefined ? undefined : workerTask(deps, ptyId);
  if (ptyId === undefined || held === undefined) return refuse('unknown_worker', UNKNOWN_WORKER_MESSAGE);
  if (isRead(fields)) {
    const saved = resultOf(held.state, taskId(held.task))?.[kind];
    return reply(typeof saved === 'string' && saved.trim() !== '' ? saved : `no ${kind} yet`);
  }
  const problem = documentProblem(kind, fields);
  if (problem !== undefined) return refuse('bad_document', problem);
  const text = renderDocument(kind, fields, held.task.item);
  const over = resultProblem({ [kind]: text }, taskResult(deps, ptyId));
  if (over !== undefined) return refuse('bad_result', over);
  await deps.dispatch({ type: 'document', ptyId, kind, text, at: new Date().toISOString() });
  if (kind !== 'handoff') deps.copyDocument?.(taskId(held.task), kind);
  return reply(`saved as result.${kind}`);
}

/** Registered for a session with a task. Its record names the kind only, never a text. */
export function registerHandoffTool(server: McpServer, deps: McpDeps, header: string | undefined): void {
  server.registerTool('hive_handoff', { description: DESCRIPTION, inputSchema: { kind: z.enum(DOCUMENT_KINDS), ...DOCUMENT_FIELDS } },
    async ({ kind, ...fields }) => recorded(deps, header, 'hive_handoff', () => answer(deps, header, kind, fields), { keys: [kind] }));
}
