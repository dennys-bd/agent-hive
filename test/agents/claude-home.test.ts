import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeLspPlugin, claudeMcpConfig, renderMcpConfig } from '../../src/agents/claude-home.js';
import type { LspServers, RunMcpServer } from '../../src/agents/runner.js';
import { SECRET } from '../secret-client.js';

// The run's --mcp-config file (#333): the Hive's server for a task's run, then every external server of the run's workspace
const EXTERNAL: RunMcpServer[] = [
  { name: 'playwright', command: 'npx', args: ['@playwright/mcp@latest'] },
  { name: 'github', url: 'https://api.githubcopilot.com/mcp/', header: { name: 'Authorization', value: 'Bearer t0k' } },
  { name: 'figma', url: 'http://127.0.0.1:3845/mcp' },
];
const ENTRIES = {
  playwright: { type: 'stdio', command: 'npx', args: ['@playwright/mcp@latest'] },
  github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer t0k' } },
  figma: { type: 'http', url: 'http://127.0.0.1:3845/mcp' },
};
const SERVER = { port: 4242, ptyId: 'W1', secret: SECRET, withHive: true, external: EXTERNAL };

test('a task run\'s MCP file holds the Hive\'s server, then every external one: a command as stdio, a URL as http with its header (#333)', () => {
  assert.deepEqual(JSON.parse(claudeMcpConfig(SERVER)), { mcpServers: { ...renderMcpConfig(4242, 'W1', SECRET).mcpServers, ...ENTRIES } });
});

test('a local session\'s file holds only the external servers; with none it lists no server, as before (#333, #587)', () => {
  assert.deepEqual(JSON.parse(claudeMcpConfig({ ...SERVER, withHive: false })), { mcpServers: ENTRIES });
  assert.deepEqual(JSON.parse(claudeMcpConfig({ ...SERVER, withHive: false, external: [] })), { mcpServers: {} });
});

test('the language-server plugin keeps an entry\'s env, which the LSP mux runs under (F5F62API-1)', () => {
  const servers: LspServers = {
    'typescript-language-server': {
      command: '/n/node', args: ['/m/lsp-mux-main.js', '/h/lsp/hive/mux-typescript-language-server.json'],
      env: { ELECTRON_RUN_AS_NODE: '1' }, extensionToLanguage: { '.ts': 'typescript' },
    },
  };
  const file = claudeLspPlugin(servers).find((f) => f.path === '.lsp.json');
  assert.deepEqual(JSON.parse(file?.content ?? '{}'), servers);
});

test('the language-server plugin names its files with / on every OS: a distro reads the names as they are (#1348)', () => {
  assert.deepEqual(claudeLspPlugin({}).map((file) => file.path), ['.claude-plugin/plugin.json', '.lsp.json']);
});
