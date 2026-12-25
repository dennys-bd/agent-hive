// The model behind the lane's Codex (#1331): CI has no OpenAI login, so a server in the distro speaks the Responses API's stream. Its first
// answer calls the Hive's hive_done and the next, once the call's output is in the request, is a message, which ends the turn.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Machine } from '../../src/machine.js';
import { hear } from '../hear-child.js';

export interface ModelRequest { hasBuildSkill: boolean; hasOutput: boolean }
export interface FakeModel { port: number; requests(): ModelRequest[]; text(): string }

// Run by the distro's node with -e. stdout: the port on the first line, then one JSON line per request, never the request itself.
// A skill is listed by its bare name; an agent's description names the same one as /hive:build
const SERVER = `
const http = require('node:http');
const CALL = { type: 'function_call', id: 'f1', call_id: 'c1', name: 'hive_done', namespace: 'mcp__hive', arguments: '{}' };
const MESSAGE = { type: 'message', role: 'assistant', id: 'm1', content: [{ type: 'output_text', text: 'finished' }] };
const USAGE = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
let count = 0;
const answer = (text, res) => {
  const hasOutput = (JSON.parse(text).input || []).some((item) => item.type === 'function_call_output');
  const id = 'r' + (count += 1);
  console.log(JSON.stringify({ hasBuildSkill: /[^\\w\\/]hive:build\\b/.test(text), hasOutput }));
  const events = [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', output_index: 0, item: hasOutput ? MESSAGE : CALL },
    { type: 'response.completed', response: { id, usage: USAGE } },
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(events.map((event) => 'event: ' + event.type + '\\ndata: ' + JSON.stringify(event) + '\\n\\n').join(''));
};
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    answer(Buffer.concat(chunks).toString('utf8'), res);
  });
});
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
`;

/** The server listening on the distro's loopback, killed after the test. */
export async function fakeModel(t: TestContext, machine: Machine, cwd: string): Promise<FakeModel> {
  const child = machine.process('node', ['-e', SERVER], { cwd, env: {} });
  t.after(() => { child.kill(); });
  const heard = hear(child);
  const port = Number(await heard.line());
  assert.ok(Number.isInteger(port) && port > 0, 'the fake model\'s port');
  const text = (): string => `model: ${heard.stdout().toString('utf8')}${heard.stderr().toString('utf8')}`;
  // the last piece is the line still being written
  const requests = (): ModelRequest[] => heard.stdout().toString('utf8').split('\n').slice(1, -1).map((line) => JSON.parse(line) as ModelRequest);
  return { port, requests, text };
}
