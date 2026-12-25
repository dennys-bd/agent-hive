// What the real distro has, read through its own login shell (#1324): its node, and an executable installed after the helper started, which
// the helper's own list cannot know.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homeOf, realWsl } from './real-wsl.js';

const NODE_MAJOR = /^v(\d+)\./;

test('the read answers the lane\'s node, and finds a tool put in ~/.local/bin after the helper started (#1324)', async (t) => {
  const { machine, removeAfter } = realWsl(t);
  const bin = machine.paths.join(await homeOf(machine), '.local', 'bin');
  const glab = machine.paths.join(bin, 'glab');
  const toolOf = async (name: string) => (await machine.readTools())?.tools.find((tool) => tool.tool === name);
  assert.ok(Number(NODE_MAJOR.exec((await toolOf('node'))?.version ?? '')?.[1]) >= 24);
  assert.deepEqual(await toolOf('glab'), { tool: 'glab', available: false });
  await machine.fs.mkdir(bin, { recursive: true });
  removeAfter(glab);
  await machine.fs.writeFile(glab, '#!/bin/sh\necho glab 1.2.3\n');
  await machine.fs.chmod(glab, 0o755);
  assert.deepEqual(await toolOf('glab'), { tool: 'glab', available: true, version: 'glab 1.2.3' });
});
