// The session's side of a proposal (#1407): read the workspace's settings, propose changes to them. Neither writes a setting: only the user's
// click on the review page does. Optional tools (#333): REGISTER in mcp-optional.ts holds them.
import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { workspaceByName } from './config.js';
import { callerOf } from './mcp-caller.js';
import { type McpDeps, recorded, refuse, reply, UNKNOWN_WORKER_MESSAGE } from './mcp-kit.js';
import { ITEMS_SCHEMA, type ItemsProblem, parseItems } from './proposal-items.js';
import { workspaceSettings } from './proposal-settings.js';
import { type DroppedItem, sessionOf, stampProposal } from './proposal.js';

export type ProposalToolDeps = Pick<McpDeps, 'live' | 'facts' | 'proposals' | 'hiveVariables'>;

export const SETTINGS_DESCRIPTION = "Read the Hive's settings of this session's workspace, as JSON: the worktree setup and teardown with their timeouts, the base branch, the nested repos and the paths the user dismissed (notNestedRepos), the template variables with their definition, value and where it comes from, the commands with the line that runs here (shared: the line of every workspace without its own), the semaphores, the editor's tools, and the items of the pending proposal. A missing key has no value. An editor tool that is not listed is on, with no arguments, in every workspace. env lists names only, never values. It only reads.";
export const PROPOSE_DESCRIPTION = 'Propose changes to the settings of this session\'s workspace. Nothing changes: the user reviews and applies each item in Settings. items: 1 to 50, each { kind, value, reason: { text, source } } plus its kind\'s own fields, one item per target; source is { file: <path> }, or "session" when the user answered it. A timeout is text such as 5m. No item carries env or clears a setting. A call replaces the pending proposal whole, so send again the pending items that should stay. An item whose value is already set is left out and named in alreadySet; when every item is, no proposal is left pending. One bad item refuses the call, with its index, and saves nothing.';

// Loose on purpose, as benchmark_draft's: the agent sees the shape, and a bad item reaches parseItems, whose words carry its index
const PROPOSE_ARGS = { items: z.unknown().meta(ITEMS_SCHEMA) };

const problemText = ({ index, message }: ItemsProblem): string => (index === undefined ? message : `items[${index}]: ${message}`);
const alreadySet = ({ index, item }: DroppedItem) => ({ index, kind: item.kind, ...('name' in item ? { name: item.name } : {}) });

export function registerSettingsTool(server: McpServer, deps: ProposalToolDeps, header: string | undefined): void {
  server.registerTool('hive_settings', { description: SETTINGS_DESCRIPTION, inputSchema: {} }, async () => recorded(deps, header, 'hive_settings', async () => {
    const caller = callerOf(deps, header);
    if (!caller) return refuse('unknown_worker', UNKNOWN_WORKER_MESSAGE);
    const { name } = caller.workspace;
    const file = await deps.proposals.read(name);
    const now = callerOf(deps, header); // read again: a save may have landed while the file was read
    if (now?.workspace.name !== name) return refuse('unknown_worker', UNKNOWN_WORKER_MESSAGE);
    return reply(JSON.stringify(workspaceSettings(now.config, now.workspace, deps.hiveVariables, file)));
  }));
}

export function registerProposeTool(server: McpServer, deps: ProposalToolDeps, header: string | undefined): void {
  server.registerTool('hive_propose', { description: PROPOSE_DESCRIPTION, inputSchema: PROPOSE_ARGS }, async ({ items }) => recorded(deps, header, 'hive_propose', async () => {
    const caller = callerOf(deps, header);
    if (!caller) return refuse('unknown_worker', UNKNOWN_WORKER_MESSAGE);
    const parsed = parseItems(items);
    if (!Array.isArray(parsed)) return refuse('bad_proposal', problemText(parsed));
    const { name } = caller.workspace;
    const { proposal, dropped } = stampProposal(caller.config, name, parsed, { id: randomUUID(), at: new Date().toISOString(), session: sessionOf(caller.worker) });
    await deps.proposals.save(name, proposal);
    // The store writes nothing for a workspace that left meanwhile, and its answer does not say so
    const config = deps.live()?.config;
    if (config === undefined || workspaceByName(config, name) === undefined) return refuse('unknown_worker', UNKNOWN_WORKER_MESSAGE);
    return reply(JSON.stringify({ saved: proposal?.items.length ?? 0, alreadySet: dropped.map(alreadySet) }));
  }));
}
