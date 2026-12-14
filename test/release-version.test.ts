import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as ReleaseVersion from '../scripts/release-version.mjs';
import { tempDir } from './temp-dir.js';

const SCRIPT = new URL('../../scripts/release-version.mjs', import.meta.url);
const { isSemver, checkVersion }: typeof ReleaseVersion = await import(SCRIPT.href);

// A lookup that records what it was asked, so a test can prove a bad version never reaches git or gh.
function fakeLookup(tags: readonly string[] = [], releases: readonly string[] = []) {
  const calls: string[] = [];
  return {
    calls,
    tagExists: async (tag: string) => {
      calls.push(`tag ${tag}`);
      return tags.includes(tag);
    },
    releaseExists: async (tag: string) => {
      calls.push(`release ${tag}`);
      return releases.includes(tag);
    },
  };
}

test('isSemver accepts MAJOR.MINOR.PATCH with an optional pre-release', () => {
  for (const version of ['1.0.0', '0.1.0', '10.20.30', '1.0.0-beta.1', '0.0.0-dry', '1.0.0-rc-1.2']) {
    assert.equal(isSemver(version), true, version);
  }
});

test('isSemver refuses a "v", build metadata, leading zeros and partial versions', () => {
  for (const version of ['v1.0.0', '1.0', '1', '1.0.0+build.1', '01.0.0', '1.01.0', '1.0.0-01', '1.0.0-', '1.0.0-beta..1', '', ' 1.0.0']) {
    assert.equal(isSemver(version), false, JSON.stringify(version));
  }
});

test('a version that is not semver fails before any lookup', async () => {
  const lookup = fakeLookup();
  const result = await checkVersion('v1.0.0', undefined, lookup);
  assert.deepEqual(result, {
    ok: false,
    error: 'release-version: "v1.0.0" is not a semver version (MAJOR.MINOR.PATCH[-PRERELEASE], no "v", no "+")',
    prerelease: false,
  });
  assert.deepEqual(lookup.calls, []);
});

test('a ref other than main fails before any lookup', async () => {
  const lookup = fakeLookup();
  const result = await checkVersion('1.0.0', 'refs/heads/feature', lookup);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'release-version: releases are dispatched from refs/heads/main, not refs/heads/feature');
  assert.deepEqual(lookup.calls, []);
});

test('an undefined ref is not checked', async () => {
  const result = await checkVersion('1.0.0', undefined, fakeLookup());
  assert.deepEqual(result, { ok: true, prerelease: false });
});

test('an existing tag fails', async () => {
  const result = await checkVersion('1.0.0', 'refs/heads/main', fakeLookup(['v1.0.0']));
  assert.equal(result.ok, false);
  assert.equal(result.error, 'release-version: tag v1.0.0 already exists');
});

test('an existing release fails, its tag absent (a draft has no tag yet)', async () => {
  const lookup = fakeLookup([], ['v1.0.0']);
  const result = await checkVersion('1.0.0', 'refs/heads/main', lookup);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'release-version: a release v1.0.0 already exists');
  assert.deepEqual(lookup.calls, ['tag v1.0.0', 'release v1.0.0']);
});

test('a free version passes, and a pre-release says so', async () => {
  assert.deepEqual(await checkVersion('1.0.0', 'refs/heads/main', fakeLookup()), { ok: true, prerelease: false });
  assert.deepEqual(await checkVersion('1.0.0-beta.1', 'refs/heads/main', fakeLookup()), { ok: true, prerelease: true });
});

test('the CLI exits 1 with one line on a bad version and writes no output', async (t: TestContext) => {
  const output = join(await tempDir(t, 'release-version-'), 'github-output');
  writeFileSync(output, '');
  // the version fails before any lookup, so neither git nor gh runs
  const run = spawnSync(process.execPath, [fileURLToPath(SCRIPT)], {
    env: { ...process.env, VERSION: '1.0', RELEASE_REF: '', GITHUB_OUTPUT: output },
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.equal(run.stderr.trim(), 'release-version: "1.0" is not a semver version (MAJOR.MINOR.PATCH[-PRERELEASE], no "v", no "+")');
  assert.equal(readFileSync(output, 'utf8'), '');
});
