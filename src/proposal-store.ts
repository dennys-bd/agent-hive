import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createJsonStore } from './json-store.js';
import type { Logger } from './log.js';
import { errorName } from './memory.js';
import { STORED_ITEM } from './proposal-items.js';
import { isNameMap } from './settings-save.js';
import { AGENT_IDS, type ProposalAsked, type ProposalFile, type WorkspaceProposal } from './types.js';

// A workspace's proposal (#1405): one private JSON file per workspace under <home>/proposals/, outside State, as a PR's review is. The edits
// are pure; every write and every removal goes through here and calls the one notifier.

const DIR = 'proposals';
const EXTENSION = '.json';
const QUIET: ProposalFile = {};

/** The file of a workspace: its name encoded, as the memory's is, so nothing leaves the folder. */
export const proposalPath = (home: string, workspace: string): string => join(home, DIR, `${encodeURIComponent(workspace)}${EXTENSION}`);

const session = z.strictObject({ runId: z.string(), activityId: z.string(), agent: z.enum(AGENT_IDS), sessionId: z.string().optional() });
const FILE = z.strictObject({
  asked: z.strictObject({ at: z.string(), session }).optional(),
  proposal: z.strictObject({ id: z.string().min(1), at: z.string(), session, items: z.array(STORED_ITEM).min(1) }).optional(),
}) satisfies z.ZodType<ProposalFile>;

// Read as quiet, unlike a memory's file: a proposal is cheap to ask for again, and a new shape must not block every later save. The class
// alone is logged: the message may quote the file, whose lines are the user's shell
function parseFile(raw: unknown, workspace: string, log: Pick<Logger, 'warn'>): ProposalFile {
  const parsed = FILE.safeParse(raw);
  if (parsed.success) return parsed.data;
  log.warn(`proposal ${workspace}: the stored file has another shape and reads as none (${errorName(parsed.error)})`);
  return QUIET;
}

const isQuiet = (file: ProposalFile): boolean => file.asked === undefined && file.proposal === undefined;
const saved = (file: ProposalFile, proposal: WorkspaceProposal | undefined): ProposalFile => {
  if (proposal !== undefined) return { proposal };
  return isQuiet(file) ? file : QUIET;
};

function applied(file: ProposalFile, proposalId: string, itemIds: readonly string[]): ProposalFile {
  const { proposal } = file;
  if (proposal === undefined || proposal.id !== proposalId || !proposal.items.some((item) => !item.applied && itemIds.includes(item.id))) return file;
  const items = proposal.items.map((item) => (itemIds.includes(item.id) ? { ...item, applied: true } : item));
  return items.every((item) => item.applied) ? QUIET : { ...file, proposal: { ...proposal, items } };
}

/** The names whose files a save keeps: a renamed workspace's proposal goes under both names, since a name may be taken over in the same save. */
export function keptNames(names: readonly string[], renames: unknown): string[] {
  const moved = isNameMap(renames) ? Object.entries(renames).filter(([from, to]) => from !== to).flat() : [];
  return names.filter((name) => !moved.includes(name));
}

/** Every method but retain answers the file after it. */
export interface ProposalStore {
  read(workspace: string): Promise<ProposalFile>;
  ask(workspace: string, asked: ProposalAsked): Promise<ProposalFile>;
  save(workspace: string, proposal: WorkspaceProposal | undefined): Promise<ProposalFile>; // undefined: nothing was left to propose
  markApplied(workspace: string, proposalId: string, itemIds: readonly string[]): Promise<ProposalFile>; // the last one closes the proposal
  discard(workspace: string, proposalId: string): Promise<ProposalFile>;
  retain(workspaces: readonly string[]): Promise<void>; // removes the file of every workspace not named
}

/** isLive: whether the live config has the workspace; an edit after it left writes nothing. notify: once per write or removal, after it. */
export interface ProposalStoreDeps { home: string; isLive(workspace: string): boolean; notify(workspace: string): void; log: Pick<Logger, 'warn'> }

// A file's workspace; none for a leftover temp file or a name the Hive never wrote
function workspaceOf(file: string): string[] {
  if (!file.endsWith(EXTENSION)) return [];
  try {
    return [decodeURIComponent(file.slice(0, -EXTENSION.length))];
  } catch {
    return [];
  }
}

async function storedWorkspaces(home: string): Promise<string[]> {
  const files = await readdir(join(home, DIR)).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; // no proposal was ever saved
    throw err;
  });
  return files.flatMap(workspaceOf);
}

export function createProposalStore({ home, isLive, notify, log }: ProposalStoreDeps): ProposalStore {
  const files = createJsonStore<ProposalFile>({
    pathOf: (workspace) => proposalPath(home, workspace), empty: QUIET, parse: (raw, workspace) => parseFile(raw, workspace, log), isLive, private: true,
  });
  async function edit(workspace: string, change: (file: ProposalFile) => ProposalFile): Promise<ProposalFile> {
    let isWritten = false;
    const next = await files.update(workspace, (file) => {
      const changed = change(file);
      isWritten = changed !== file && isLive(workspace); // the JSON store's own rule
      return changed;
    });
    if (isWritten) notify(workspace);
    return next;
  }
  return {
    read: files.read,
    ask: (workspace, asked) => edit(workspace, (file) => ({ ...file, asked })),
    save: (workspace, proposal) => edit(workspace, (file) => saved(file, proposal)),
    markApplied: (workspace, proposalId, itemIds) => edit(workspace, (file) => applied(file, proposalId, itemIds)),
    discard: (workspace, proposalId) => edit(workspace, (file) => (file.proposal?.id === proposalId ? QUIET : file)),
    async retain(workspaces) {
      const gone = (await storedWorkspaces(home)).filter((workspace) => !workspaces.includes(workspace));
      const removals = await Promise.allSettled(gone.map(async (workspace) => { await files.remove(workspace); notify(workspace); }));
      const failed = removals.find((removal) => removal.status === 'rejected'); // thrown last: after a swap of names no later sweep takes a file left
      if (failed !== undefined) throw failed.reason;
    },
  };
}
