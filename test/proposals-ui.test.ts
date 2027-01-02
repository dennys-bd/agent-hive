import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { MESSAGES, setLanguage } from '../src/ui/i18n.js';
import { WriteCancelled } from '../src/ui/lib/api.js';
import { applyProposal, askProblem, discardProposal, kindsText, listText, offersAfterSave, openOffers, readProposal, refreshProposals, resetProposals, summariesNow } from '../src/ui/lib/proposals.js';
import { resetViewState } from '../src/ui/lib/view-state.js';

// The client module for proposals (#1410): its reads, its offers and its words
afterEach(() => { resetProposals(); resetViewState(); setLanguage('en'); });

const row = (name: string, savedName: string = name) => ({ name, savedName });
const answer = (body: unknown): Response => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

test('a save offers the rows it adds, keeps an open offer, and drops one of a removed or renamed workspace (#1410)', () => {
  assert.deepEqual(offersAfterSave([], [row('hive'), row(' api ', '')]), ['api']);
  assert.deepEqual(offersAfterSave(['api'], [row('hive'), row('api'), row('site', '')]), ['api', 'site']);
  assert.deepEqual(offersAfterSave(['api', 'site'], [row('hive'), row('web', 'api')]), []);
});

test('an offers value of another shape reads as none (#1410)', () => {
  for (const stored of [undefined, 'api', { api: true }, ['api', 7]]) {
    resetViewState({ proposalOffers: stored });
    assert.deepEqual(openOffers(), []);
  }
  resetViewState({ proposalOffers: ['api'] });
  assert.deepEqual(openOffers(), ['api']);
});

test('an older read never lands over a newer one, and a failed read keeps what is known (#1410)', async (t) => {
  const sent: ((res: Response) => void)[] = [];
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>((resolve) => { sent.push(resolve); }));
  const [older, newer] = [refreshProposals(), refreshProposals()];
  sent[1]?.(answer({ workspaces: [{ workspace: 'new' }] }));
  await newer;
  sent[0]?.(answer({ workspaces: [{ workspace: 'old' }] }));
  await older;
  assert.deepEqual(summariesNow(), [{ workspace: 'new' }]);
  const failed = refreshProposals();
  sent[2]?.(answer([]));
  await assert.rejects(failed);
  assert.deepEqual(summariesNow(), [{ workspace: 'new' }]);
});

test('the kinds read as words, each once and in one order, in the page\'s language (#1410)', () => {
  assert.equal(kindsText(['semaphore', 'variable', 'setupTimeout', 'command', 'setup']), 'setup, variables, and commands');
  assert.equal(kindsText(['languageServer', 'nestedRepo']), 'repository and editor');
  setLanguage('pt');
  assert.equal(kindsText(['command', 'variable', 'teardown']), 'preparo, variáveis e comandos');
});

test('a refused ask is worded by its code; raw server words never show, and a cancelled write says nothing (#1410)', () => {
  const refused = (code: string | undefined, message = 'raw words'): Error => Object.assign(new Error(message), code === undefined ? {} : { code });
  assert.equal(askProblem(refused('mcp_off')), MESSAGES.en['proposal.refused.mcp_off']);
  assert.equal(askProblem(refused('unknown_workspace')), MESSAGES.en['proposal.refused.unknown_workspace']);
  assert.equal(askProblem(refused('machine_needs', 'hive needs Git for Windows')), 'hive needs Git for Windows');
  assert.equal(askProblem(refused(undefined)), MESSAGES.en['proposal.refused.unexpected']);
  assert.equal(askProblem(refused('boom')), MESSAGES.en['proposal.refused.unexpected']);
  assert.equal(askProblem(new WriteCancelled()), undefined);
});

test('a proposal is read, applied and discarded at its workspace\'s route, whatever its name holds (#1411)', async (t) => {
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push([init?.method ?? 'GET', String(input), init?.body === undefined ? undefined : JSON.parse(String(init.body))]);
    return answer(init === undefined ? { proposal: { id: 'p1' } } : { ok: true });
  });
  assert.deepEqual(await readProposal('my api'), { id: 'p1' });
  await applyProposal('my api', 'p1', ['a', 'b']);
  await discardProposal('my api', 'p1');
  assert.deepEqual(sent, [
    ['GET', '/workspaces/my%20api/proposal', undefined],
    ['POST', '/workspaces/my%20api/proposal/apply', { id: 'p1', items: ['a', 'b'] }],
    ['POST', '/workspaces/my%20api/proposal/discard', { id: 'p1' }],
  ]);
});

test('a quiet workspace has no proposal to read (#1411)', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => answer({}));
  assert.equal(await readProposal('hive'), undefined);
});

test('names read as a list in the page\'s language (#1411)', () => {
  assert.equal(listText(['test', 'lint']), 'test and lint');
  setLanguage('pt');
  assert.equal(listText(['test', 'lint', 'build']), 'test, lint e build');
});
