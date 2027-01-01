import { vi } from 'vitest';
import type { MachinesRead } from '../../src/ui/lib/machines';
import type { HostFacts, MachineLack, MachinesAnswer, MachineStatus } from '../../src/types';

/** What the machine routes answer, for the tests of useMachines and of the machines card (#1340). */
export const lack = (what: MachineLack['what'], level: MachineLack['level'] = 'optional', kind: MachineLack['kind'] = 'install'): MachineLack =>
  ({ what, kind, level, url: what === 'git' ? 'https://gitforwindows.org' : `https://example.com/${what}` });

export const LOCAL: MachineStatus = {
  id: 'local', status: 'ready', used: true,
  tools: [{ tool: 'git', available: true, version: 'git version 2.52.0.windows.1' }, { tool: 'gh', available: false }, { tool: 'glab', available: false }],
  agents: [{ agent: 'claude', available: false }, { agent: 'codex', available: true, version: 'codex-cli 0.98.0' }, { agent: 'copilot', available: false }],
  lacks: [lack('claude'), lack('copilot'), lack('gh'), lack('glab')],
};
export const UBUNTU: MachineStatus = {
  id: 'wsl:Ubuntu-24.04', status: 'ready', used: true, wslVersion: 2,
  tools: [{ tool: 'git', available: true, version: 'git version 2.43.0' }, { tool: 'gh', available: true, version: 'gh version 2.97.0 (2026-11-02)' }, { tool: 'glab', available: false }, { tool: 'node', available: true, version: 'v24.11.0' }],
  agents: [{ agent: 'claude', available: true, version: '2.1.334 (Claude Code)' }, { agent: 'codex', available: false }, { agent: 'copilot', available: false }],
  lacks: [lack('codex'), lack('copilot'), lack('glab')],
};

export const answerOf = (machines: MachineStatus[], facts: HostFacts = {}): MachinesAnswer =>
  ({ machines, wsl: true, defaultDistro: 'Ubuntu-24.04', winget: true, ...facts });

/** One route's answer: a body with 200, or a refusal's. A promise holds the request open until the test settles it. */
export interface Reply { status?: number; body: unknown }
export type Answers = Record<string, Reply | Promise<Reply>>; // by "<METHOD> <path>"; any other route answers {}

/** A reply the test sends when it wants to. */
export function later(): { reply: Promise<Reply>; send(reply: Reply): void } {
  let send: (reply: Reply) => void = () => undefined;
  const reply = new Promise<Reply>((resolve) => { send = resolve; });
  return { reply, send: (answer) => send(answer) };
}

/** Stubs fetch over `answers`, read at each request so a test may change them, and answers what was asked, in order. */
export function serve(answers: Answers): { asked: string[]; bodies: unknown[] } {
  const asked: string[] = [];
  const bodies: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = `${init?.method ?? 'GET'} ${String(input)}`;
    asked.push(route);
    bodies.push(init?.body === undefined ? undefined : JSON.parse(String(init.body)));
    const { status = 200, body } = await (answers[route] ?? { body: {} });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }));
  return { asked, bodies };
}

/** A read as useMachines holds it, for a card that takes one (#1341). machines undefined: before the first answer. */
export const readOf = (machines: readonly MachineStatus[] | undefined, host: HostFacts = {}, rest: Partial<MachinesRead> = {}): MachinesRead => ({
  machines, host, facts: undefined, jobs: {}, check: async () => undefined, recheck: async () => undefined, reload: async () => undefined, install: () => undefined, cancel: async () => true, ...rest,
});
/** One machine with no facts, as off Windows: the agents are the ones the card is given. */
export const ONE_MACHINE = readOf([{ id: 'local', status: 'ready', used: true, lacks: [] }]);
