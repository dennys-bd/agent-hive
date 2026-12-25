import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createGithubAccount } from '../src/github-account.js';
import type { GhToken } from '../src/github-token.js';
import type { MachineInstallEvent, MachineInstallsAnswer, MachinesAnswer } from '../src/types.js';
import { fakeWinget, pidsIn } from './fake-winget.js';
import { bootLateGit, lateGit, SHELL_FILES } from './fixtures/late-git.js';
import { gone } from './process-probe.js';
import { tempDir } from './temp-dir.js';

const EVENT = /event: machineInstall\ndata: (.*)\n\n/g;

// The machineInstall events of the state stream up to the one whose state is `last`
async function eventsUntil(stream: Response, last: string): Promise<MachineInstallEvent[]> {
  const reader = stream.body?.getReader() ?? assert.fail('no stream');
  const decoder = new TextDecoder();
  for (let text = ''; ; ) {
    const { done, value } = await reader.read();
    assert.equal(done, false, 'the stream ended first');
    text += decoder.decode(value, { stream: true });
    const events = [...text.matchAll(EVENT)].map((match) => JSON.parse(match[1] ?? '') as MachineInstallEvent);
    if (events.at(-1)?.state.state === last) {
      await reader.cancel();
      return events;
    }
  }
}

test('after a Git for Windows job the lack is gone and the shims exist when the done event arrives, with no restart (#1337)', { timeout: 60_000 }, async (t) => {
  const git = lateGit();
  let forgotten = 0;
  const gh: GhToken = { token: async () => { throw new Error('no gh here'); }, login: async () => '', invalidate: () => { forgotten += 1; } };
  const { home, call } = await bootLateGit(t, git, { winget: { platform: 'win32', find: () => fakeWinget() }, githubAccount: createGithubAccount({ machine: gh }) });
  const lacksGit = async (): Promise<boolean | undefined> => ((await (await call('GET', '/machines')).json()) as MachinesAnswer).machines[0]?.lacks.some((lack) => lack.what === 'git');
  assert.deepEqual([await lacksGit(), existsSync(join(home, 'bin'))], [true, false]);
  const stream = await call('GET', '/events');
  const before = forgotten;
  git.install(); // what the installer would leave: nothing looks for it until the job ends
  assert.equal((await call('POST', '/machines/local/installs/git')).status, 202);
  assert.deepEqual(await eventsUntil(stream, 'done'), [
    { machine: 'local', tool: 'git', state: { state: 'running' } }, { machine: 'local', tool: 'git', state: { state: 'done', found: true } },
  ]);
  assert.equal(forgotten, before + 1, 'the gh login held was dropped before the event');
  assert.equal(await lacksGit(), false);
  assert.deepEqual(SHELL_FILES.filter((file) => !existsSync(join(home, file))), []);
});

test('a running job refuses a second one, is cancelled by DELETE, and its state is there for a page that reloads (#1337)', { timeout: 60_000 }, async (t) => {
  const pidsFile = join(await tempDir(t, 'winget-'), 'pids');
  const { call } = await bootLateGit(t, lateGit(), { winget: { platform: 'win32', find: () => fakeWinget({ pidsFile }) } });
  const stream = await call('GET', '/events');
  assert.equal((await call('POST', '/machines/local/installs/gh')).status, 202);
  const [winget] = await pidsIn(pidsFile);
  assert.equal((await call('POST', '/machines/local/installs/glab')).status, 409);
  assert.equal((await call('DELETE', '/machines/local/installs/gh')).status, 200);
  assert.equal((await eventsUntil(stream, 'cancelled')).length, 2);
  assert.equal(await gone(winget), true);
  const { installs } = (await (await call('GET', '/machines/local/installs')).json()) as MachineInstallsAnswer;
  assert.deepEqual(installs.find((row) => row.tool === 'gh')?.state, { state: 'cancelled' });
});
