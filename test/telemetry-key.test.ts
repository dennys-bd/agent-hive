import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Only a dispatched release packages the telemetry key (#761). The workflows run on GitHub alone, so their text is what is checked here; each
// package job checks the package itself
const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('CI packages with no key, and a release only when dispatched (#761)', () => {
  for (const name of ['ci', 'package']) assert.doesNotMatch(read(`.github/workflows/${name}.yml`), /telemetry_key|secrets: inherit/i, name);
  const release = read('.github/workflows/release.yml');
  const given = release.split('\n').filter((line) => line.includes('telemetry_key:'));
  assert.equal(given.length, 3);
  for (const line of given) assert.match(line, /github\.event_name == 'workflow_dispatch' && secrets\.TELEMETRY_KEY \|\| ''/);
});

test('each package job passes the key through env and checks the packaged one; the repository has none (#761)', () => {
  for (const os of ['mac', 'win', 'linux']) {
    const text = read(`.github/workflows/package-${os}.yml`);
    assert.match(text, /\$\{TELEMETRY_KEY:\+-c\.extraMetadata\.telemetryKey="\$TELEMETRY_KEY"\}/, os); // no argument without a key
    assert.ok(text.includes('The package carries the telemetry key only when one was given'), os);
    assert.doesNotMatch(text, /run:.*secrets\.telemetry_key/, os);
  }
  assert.equal('telemetryKey' in (JSON.parse(read('package.json')) as object), false);
});
