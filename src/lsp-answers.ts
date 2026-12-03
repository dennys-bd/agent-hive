// What the editor's host (lsp-process.ts) and the workers' LSP mux (lsp-mux.ts, F5F62API-1) answer a language server: one place, so both give
// a server the same answers.
import { fileUri } from './lsp-uri.js';

type Id = string | number;
// Not node:path's basename: biome restricts node:path here (#927), and a root's last segment reads the same for either separator
const basename = (path: string): string => path.split(/[\\/]/).filter((segment) => segment !== '').at(-1) ?? '';
const METHOD_NOT_FOUND = -32601;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// eslint's server asks its settings and validates nothing without them (#782): validate on, run on type, the root as the working directory
export const eslintSettings = (root: string): Record<string, unknown> => ({
  validate: 'on', run: 'onType', workingDirectory: { directory: root }, workspaceFolder: { uri: fileUri(root), name: basename(root) },
  nodePath: null, options: {}, rulesCustomizations: [], quiet: false, onIgnoredFiles: 'off', format: false, experimental: {},
  problems: { shortenToSingleLine: false }, codeActionOnSave: { enable: false, mode: 'all' },
  codeAction: { disableRuleComment: { enable: true, location: 'separateLine', commentStyle: 'line' }, showDocumentation: { enable: false } },
});

/** What a checker's server gets for each workspace/configuration item (#782): eslint its settings, any other nothing. */
export const configurationOf = (checker: string, root: string): unknown => (checker === 'eslint' ? eslintSettings(root) : undefined);

// The server's own requests the host answers (#780): every server runs on its defaults and reads the project's config files
function resultOf(method: string, params: unknown, root: string, configuration: unknown): { result: unknown } | undefined {
  switch (method) {
    case 'workspace/configuration': return { result: (isRecord(params) && Array.isArray(params.items) ? params.items : []).map(() => configuration) };
    case 'client/registerCapability': case 'client/unregisterCapability': case 'window/workDoneProgress/create': case 'window/showMessageRequest':
      return { result: null };
    case 'workspace/workspaceFolders': return { result: [{ uri: fileUri(root), name: basename(root) }] };
    case 'workspace/applyEdit': return { result: { applied: false } };
    default: return undefined;
  }
}

/** The answer to a request a server makes itself (#780). */
export function answerServerRequest(id: Id, method: string, params: unknown, root: string, configuration: unknown = null):
  { id: Id; result: unknown } | { id: Id; error: { code: number; message: string } } {
  const answer = resultOf(method, params, root, configuration);
  return answer ? { id, result: answer.result } : { id, error: { code: METHOD_NOT_FOUND, message: `${method} is not handled by the Hive` } };
}
