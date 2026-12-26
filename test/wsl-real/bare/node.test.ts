// The Hive's own Node in a distro that has none (#1314): the pinned archive from its real address, on the kernel of each lane. These run
// before the lane installs Node in the distro.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bringNode, HIVE_NODE } from '../../../src/wsl/hive-node.js';
import { DISTRO, hiveFolderOf, homeOf, LANE_WSL, laneNodes, openPty, realWsl, shellSpec, stdoutOf, within } from '../real-wsl.js';

const PTY_MS = 10_000;

test('with no node in the distro the machine brings the pinned one, runs a command and a pty, and leaves the user\'s PATH alone (#1314)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  await machine.whenReady();
  assert.equal(await stdoutOf(machine, 'uname', ['-s']), 'Linux\n');
  assert.equal(machine.hiveNode(), HIVE_NODE.version);
  // the word is put together by printf: the pty also shows the command line, which must not hold it
  const run = await openPty(t, machine, shellSpec('wsl1314path', await freshDir(), 'read -r go; command -v node || printf "%s-%s" none here'));
  machine.pty.write('wsl1314path', 'go\r');
  await within(PTY_MS, async () => run.output().includes('none-here'), 'no node on the login PATH', () => run.output());
});

test('with a node of the user\'s own that the kernel refuses, the helper runs on the Hive\'s (#1314)', async (t) => {
  const lane = realWsl(t);
  await lane.machine.whenReady();
  const broken = lane.machine.paths.join(await homeOf(lane.machine), '.local', 'bin', 'node');
  await lane.machine.fs.writeFile(broken, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]), { mode: 0o755 }); // an ELF header with nothing after it
  lane.removeAfter(broken);
  const machine = lane.reopen(() => 1);
  await machine.whenReady();
  assert.equal(await stdoutOf(machine, 'uname', ['-s']), 'Linux\n');
  assert.equal(machine.hiveNode(), HIVE_NODE.version);
});

test('the Node is replaced while a helper runs on it, and that helper goes on answering (#1314)', async (t) => {
  const { machine } = realWsl(t);
  await machine.whenReady();
  const folder = await hiveFolderOf(machine);
  const signal = AbortSignal.timeout(180_000);
  const inode = (): Promise<string> => stdoutOf(machine, 'stat', ['-c', '%i', `${folder}/node`]);
  const before = await inode();
  await bringNode({ ...LANE_WSL, distro: DISTRO }, folder, await laneNodes(t).archive(signal), HIVE_NODE, signal);
  assert.notEqual(await inode(), before, 'the same helper sees another file');
});
