import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWingetTool, WINGET, WINGET_TOOLS, wingetArgs, wingetCommand } from '../src/winget.js';

test('the table holds the six packages, in the order the screens list them (#1337)', () => {
  assert.deepEqual(WINGET_TOOLS.map((tool) => [tool, WINGET[tool].id]), [
    ['git', 'Git.Git'], ['claude', 'Anthropic.ClaudeCode'], ['codex', 'OpenAI.Codex'], ['copilot', 'GitHub.Copilot'], ['gh', 'GitHub.cli'], ['glab', 'GLab.GLab'],
  ]);
});

test('the argv and the shown command of every tool come from the table (#1337)', () => {
  for (const tool of WINGET_TOOLS) {
    const { id } = WINGET[tool];
    assert.deepEqual(wingetArgs(tool), ['install', '--id', id, '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements']);
    assert.equal(wingetCommand(tool), `winget install --id ${id} -e`);
  }
});

test('only a tool of the table is one: node, an inherited name and what is no text are not (#1337)', () => {
  assert.ok(WINGET_TOOLS.every(isWingetTool));
  for (const other of ['node', 'toString', '__proto__', '', 7, undefined, null, ['git']]) assert.equal(isWingetTool(other), false, String(other));
});
