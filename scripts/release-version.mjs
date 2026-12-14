// Validates a release's version before any build (#1162): semver without "v" or "+", dispatched from main, and no tag or release
// named after it yet. The workflow runs it again in the release job, whose write token is the only one that sees drafts.
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const NUMBER = '(0|[1-9]\\d*)';
// a numeric pre-release identifier has no leading zero; an alphanumeric one may hold digits anywhere
const IDENTIFIER = '(0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const SEMVER = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(-${IDENTIFIER}(\\.${IDENTIFIER})*)?$`);
const MAIN = 'refs/heads/main';
// git ls-remote --exit-code exits 2 when no ref matched
const NO_MATCHING_REF = 2;

export const isSemver = (version) => SEMVER.test(version);

export async function checkVersion(version, ref, lookup) {
  const prerelease = version.includes('-');
  const fail = (error) => ({ ok: false, error: `release-version: ${error}`, prerelease });
  if (!isSemver(version)) return fail(`"${version}" is not a semver version (MAJOR.MINOR.PATCH[-PRERELEASE], no "v", no "+")`);
  if (ref !== undefined && ref !== MAIN) return fail(`releases are dispatched from ${MAIN}, not ${ref}`);
  const tag = `v${version}`;
  if (await lookup.tagExists(tag)) return fail(`tag ${tag} already exists`);
  if (await lookup.releaseExists(tag)) return fail(`a release ${tag} already exists`);
  return { ok: true, prerelease };
}

function githubLookup(repo) {
  return {
    async tagExists(tag) {
      try {
        await run('git', ['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/${tag}`]);
        return true;
      } catch (error) {
        if (error.code === NO_MATCHING_REF) return false;
        throw error;
      }
    },
    async releaseExists(tag) {
      try {
        await run('gh', ['release', 'view', tag, '--repo', repo]);
        return true;
      } catch (error) {
        // gh exits 1 for a missing release and for any other failure: only its message tells them apart
        if (/release not found/i.test(String(error.stderr))) return false;
        throw error;
      }
    },
  };
}

async function main(env) {
  const version = env.VERSION ?? '';
  const result = await checkVersion(version, env.RELEASE_REF || undefined, githubLookup(env.GITHUB_REPOSITORY ?? ''));
  if (!result.ok) {
    console.error(result.error);
    process.exitCode = 1;
    return;
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `version=${version}\nprerelease=${result.prerelease}\n`);
  console.log(`release-version: v${version} is free${result.prerelease ? ' (pre-release)' : ''}`);
}

if (import.meta.main) {
  main(process.env).catch((error) => {
    console.error(`release-version: ${error.message}`);
    process.exitCode = 1;
  });
}
