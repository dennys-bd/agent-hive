// A server installed in the real distro (#1346): the host's download across the wsl.exe pipe, the distro's own gzip, and the binary run there.
// The registry is the test's own on the host, so no outage reaches the lane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createEditorMachines } from '../../src/editor-machines.js';
import { serverDef } from '../../src/languages.js';
import type { EditorInstallEvent } from '../../src/types.js';
import { json, rig } from '../editor-stubs.js';
import { DISTRO, hiveFolderOf, realWsl, stdoutOf, within } from './real-wsl.js';

const INSTALL_MS = 60_000;
const VERSION = '0.10.0';

test('taplo\'s .gz installs in the distro and runs from its launch path (#1346)', async (t) => {
  const { machine, removeAfter } = realWsl(t);
  const paths = machine.paths;
  const dir = paths.join(await hiveFolderOf(machine), 'editor', 'servers', 'taplo');
  removeAfter(dir);
  const arch = machine.info().arch === 'arm64' ? 'arm64' : 'x64';
  const taplo = serverDef('taplo');
  const r = await rig(t, []);
  // over one batch, so the append path is the real one: sh stops at exit and never reads the padding
  const script = `#!/bin/sh\necho taplo in the distro\nexit 0\n${randomBytes(1024 * 1024).toString('hex')}\n`;
  r.routes.set('/gh/repos/tamasfe/taplo/releases/latest', json({ tag_name: VERSION, assets: [{ name: taplo.asset?.(VERSION, arch, 'linux'), browser_download_url: `${r.base}/dl/taplo` }] }));
  r.routes.set('/dl/taplo', (res) => { res.writeHead(200); res.end(gzipSync(script)); });
  const events: EditorInstallEvent[] = [];
  const editors = createEditorMachines({
    local: { home: r.home, downloads: { allowHttp: true }, registries: { npm: `${r.base}/npm`, github: `${r.base}/gh`, goproxy: `${r.base}/go`, openvsx: `${r.base}/ovsx` } },
    machines: { local: machine, for: () => machine }, check: async () => undefined, onState: (event) => events.push(event), stopServer: async () => undefined,
  });
  const installer = await editors.at(`wsl:${DISTRO}`);
  assert.ok('act' in installer, JSON.stringify(installer));
  await installer.act({ kind: 'server', id: 'taplo' }, 'install');
  const last = (): EditorInstallEvent['state'] | undefined => events.at(-1)?.state;
  await within(INSTALL_MS, async () => last()?.state !== 'installing', 'the install', () => JSON.stringify(last()));
  assert.deepEqual(last(), { state: 'installed', version: VERSION });
  const { command } = taplo.launch({ dir, arch, platform: 'linux', version: VERSION }, 'taplo');
  assert.equal(await stdoutOf(machine, command, []), 'taplo in the distro\n');
});
