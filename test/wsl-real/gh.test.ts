// gh inside the distro (#1329): a write's body reaches its stdin over the real pipe, and no login of the host reaches its env. A script
// stands in for gh, since the lane has no GitHub login.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realWsl, stdoutOf } from './real-wsl.js';

const STAND_IN = `#!/bin/sh\ncat\nprintf "\\ntoken=%s\\n" "\${GH_TOKEN-unset}"\n`;

test('gh gets the body of a write on its stdin and no GH_TOKEN while no account is chosen (#1329)', async (t) => {
  const { machine, freshDir } = realWsl(t);
  const gh = machine.paths.join(await freshDir(), 'gh');
  await machine.fs.writeFile(gh, STAND_IN);
  await machine.fs.chmod(gh, 0o755);
  const input = JSON.stringify({ query: 'mutation', variables: { body: 'açúcar "é" $HOME\nsegunda linha' } });
  assert.equal(await stdoutOf(machine, gh, ['api', 'graphql', '--input', '-'], { input }), `${input}\ntoken=unset\n`);
});
