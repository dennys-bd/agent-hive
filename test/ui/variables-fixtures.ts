import { vi } from 'vitest';
import type { SettingsInfo, VariablesRead } from '../../src/types';
import { NO_BUILT_INS } from '../../src/template';
import { json } from './plugins-fixtures';
import { SETTINGS_INFO } from './settings-info';

const { config } = SETTINGS_INFO;
const [first] = config.comb.workspaces;
/** A Hive with the two workspaces VARIABLES_READ speaks of. */
export const CONFIGURED: SettingsInfo = {
  ...SETTINGS_INFO, config: { ...config, comb: { ...config.comb, workspaces: ['agent-hive', 'hive-site'].map((name) => ({ ...first, name, path: `/${name}` })) } },
};

/** GET /api/variables over two workspaces (#1262): a Hive list with a workspace value, a Hive number, a user's required text with no value in
 * hive-site, and a user's text nobody reads. */
export const VARIABLES_READ: VariablesRead = {
  definitions: [
    { name: 'featureFlags', owner: 'hive', type: 'list', values: ['none', 'always'], default: 'none', required: false },
    { name: 'fixTries', owner: 'hive', type: 'integer', min: 1, default: 3, required: false },
    { name: 'e2eCommand', owner: 'user', type: 'text', default: null, required: true },
    { name: 'previewHost', owner: 'user', type: 'text', default: null, required: false },
  ],
  uses: {
    featureFlags: [{ item: 'plan', lines: [12] }, { item: 'plan', version: 'mine', lines: [14] }, { item: 'spec', lines: [9, 20] }],
    fixTries: [{ item: 'build', lines: [7] }], e2eCommand: [{ passage: 'p1', lines: [4] }],
  },
  variables: { 'agent-hive': { featureFlags: 'always', e2eCommand: 'pnpm e2e' }, 'hive-site': { fixTries: 0 } },
  globals: { previewHost: 'preview.example.com' },
  builtIns: { 'agent-hive': { ...NO_BUILT_INS, nestedRepos: ['docs'] }, 'hive-site': { ...NO_BUILT_INS, baseBranch: 'main' } },
};

export interface VariablesServer { read: VariablesRead; calls: [method: string, path: string, body: unknown][]; write?(method: string, name: string, body: unknown): Response }

/** fetch answering /api/variables from `server`, as Settings needs it: its other reads find empty lists. */
export function stubVariables(server: VariablesServer): void {
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    if (path.startsWith('/settings/') || path === '/worktrees') return json([]);
    if (!path.startsWith('/api/variables')) return json({});
    if (method === 'GET') return json(server.read);
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    server.calls.push([method, path, body]);
    return server.write?.(method, decodeURIComponent(path.split('/')[3] ?? ''), body) ?? json({ ok: true });
  }));
}
