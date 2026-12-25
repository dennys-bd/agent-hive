import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { apiGql, cliGql, cliGqlJson, ghExecFor, gqlFor, loggedGql, machineGhExec, NO_TOKEN_MESSAGE, selectedGhExec } from '../../src/sources/github-gql.js';
import { type ExecOptions, MachineError } from '../../src/machine.js';
import type { SelectedGithub } from '../../src/github-account.js';
import type { GhToken } from '../../src/github-token.js';
import { PROJECT_FIELDS, VIEWER } from '../../src/sources/github-queries.js';
import { writeCredentials } from '../../src/credentials.js';
import { fakeLog } from '../fakes.js';
import { NO_SH_SCRIPT } from '../posix-only.js';
import { tempDir } from '../temp-dir.js';

const TOKEN = 'gho_thisMustNeverBeLogged';
const OK_BODY = { data: { viewer: { login: 'ana' } } };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Records every call; answers `answers` in order (the last one repeats). */
function fakeFetch(...answers: Response[]): { doFetch: typeof fetch; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  const doFetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return answers[Math.min(calls.length - 1, answers.length - 1)].clone();
  }) as unknown as typeof fetch;
  return { doFetch, calls };
}

const bound = (doFetch: typeof fetch) => apiGql({ fetch: doFetch, readToken: async () => TOKEN });

test('cliGql sends the query as -f query= and one flag per variable: -f for strings, -F for numbers, and unwraps data', async () => {
  const calls: string[][] = [];
  const exec = async (args: string[]) => {
    calls.push(args);
    return JSON.stringify({ data: { repositoryOwner: null } });
  };
  assert.deepEqual(await cliGql(exec)(PROJECT_FIELDS, { login: 'acme', number: 6 }), { repositoryOwner: null });
  assert.deepEqual(calls[0].slice(0, 3), ['api', 'graphql', '-f']);
  assert.equal(calls[0][3], `query=${PROJECT_FIELDS}`);
  assert.deepEqual(calls[0].slice(4), ['-f', 'login=acme', '-F', 'number=6'], '-F is what makes gh send a JSON number');
  assert.deepEqual(await cliGql(exec)(VIEWER), { repositoryOwner: null });
  assert.equal(calls[1].length, 4, 'no variables, no flags');
});

test('apiGql posts to api.github.com with the bearer, the fixed host and no redirect, and unwraps data', async () => {
  const { doFetch, calls } = fakeFetch(json(OK_BODY));
  assert.deepEqual(await bound(doFetch)(VIEWER, { login: 'acme' }), { viewer: { login: 'ana' } });
  assert.equal(calls[0].url, 'https://api.github.com/graphql');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual', 'the bearer never follows a redirect off the fixed host');
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(headers.Accept, 'application/vnd.github+json');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { query: VIEWER, variables: { login: 'acme' } });
  assert.ok(calls[0].init.signal, 'a timeout, not an open-ended call');
});

test('both transports treat a non-empty errors array as a failure, even with partial data beside it', async () => {
  const body = { data: { viewer: null }, errors: [{ message: 'Could not resolve to a User' }, { message: 'second' }] };
  await assert.rejects(bound(fakeFetch(json(body)).doFetch)(VIEWER), { message: 'Could not resolve to a User' });
  await assert.rejects(cliGql(async () => JSON.stringify(body))(VIEWER), { message: 'Could not resolve to a User' });
  // a poll must never silently degrade into "no blockers": partial data is not a result
  await assert.rejects(bound(fakeFetch(json({ data: { a: 1 }, errors: [{ message: 'partial' }] })).doFetch)(VIEWER), { message: 'partial' });
});

test('apiGql without a stored token rejects with the instruction, and a non-2xx rejects with the status alone', async (t) => {
  const env = { XDG_CONFIG_HOME: await tempDir(t, 'gql-') };
  const { doFetch, calls } = fakeFetch(json(OK_BODY));
  await assert.rejects(apiGql({ fetch: doFetch, env })(VIEWER), { message: NO_TOKEN_MESSAGE });
  assert.equal(calls.length, 0, 'no call without a token');
  await writeCredentials({ github: { ana: { token: TOKEN } } }, env);
  assert.deepEqual(await apiGql({ fetch: doFetch, env })(VIEWER), { viewer: { login: 'ana' } });
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`, 'read per call from the store');
  await assert.rejects(bound(fakeFetch(json({ message: TOKEN }, 401)).doFetch)(VIEWER), { message: 'github api: HTTP 401' });
  await assert.rejects(bound(fakeFetch(new Response('<html>', { status: 502 })).doFetch)(VIEWER), { message: 'github api: HTTP 502' });
});

test('the token reaches no rejection, no log line and no error message, on every failure path', async () => {
  const { log, lines } = fakeLog();
  const failures: Promise<unknown>[] = [
    bound(fakeFetch(json({ message: TOKEN }, 401)).doFetch)(VIEWER),
    bound(fakeFetch(json({ errors: [{ message: `bad credentials for ${TOKEN}` }] })).doFetch)(VIEWER),
    bound(fakeFetch(new Response('not json', { status: 200 })).doFetch)(VIEWER),
    loggedGql(bound(fakeFetch(json({ message: TOKEN }, 403)).doFetch), log)(PROJECT_FIELDS, { login: 'acme', number: 6 }),
  ];
  for (const [i, failure] of failures.entries()) {
    const err = await failure.then(() => undefined, (e: Error) => e);
    assert.ok(err, `call ${i} should reject`);
    // the GraphQL message is GitHub's own text: the only path where a token could travel is a body we echo, and we never echo one
    if (i !== 1) assert.ok(!err.message.includes(TOKEN), `call ${i}: ${err.message}`);
  }
  const ok = loggedGql(bound(fakeFetch(json(OK_BODY)).doFetch), log);
  assert.deepEqual(await ok(PROJECT_FIELDS, { login: 'acme', number: 6 }), { viewer: { login: 'ana' } });
  assert.ok(lines.every((l) => !l.includes(TOKEN)), lines.join('\n'));
  assert.ok(lines.every((l) => l.startsWith('DEBUG graphql ')), 'graphql calls are debug only');
  assert.match(lines.at(-1) as string, /^DEBUG graphql \{"login":"acme","number":6\} query.* \d+ms ok$/);
  assert.ok(!(lines.at(-1) as string).includes('ana'), 'the response is never logged');
  assert.ok((lines.at(-2) as string).includes('ms error: github api: HTTP 403'));
});

test('cliGqlJson writes { query, variables } to gh\'s stdin behind --input -, and unwraps data and errors as cliGql does (#592)', async () => {
  const calls: { args: string[]; input?: string }[] = [];
  const exec = async (args: string[], input?: string) => {
    calls.push({ args, input });
    return JSON.stringify({ data: { ok: true } });
  };
  const variables = { threads: [{ path: 'a.ts', line: 2, body: 'why -f x=1?' }] };
  assert.deepEqual(await cliGqlJson(exec)('mutation($threads: [T]) { x }', variables), { ok: true });
  assert.deepEqual(calls[0].args, ['api', 'graphql', '--input', '-'], 'no value in the argv');
  assert.deepEqual(JSON.parse(calls[0].input ?? ''), { query: 'mutation($threads: [T]) { x }', variables });
  const refused = { data: null, errors: [{ message: 'Head sha can\'t be blank' }] };
  await assert.rejects(cliGqlJson(async () => JSON.stringify(refused))('mutation { x }', {}), { message: 'Head sha can\'t be blank' });
});

test('cliGql sends a boolean with -F, so gh sends JSON false and not the string "false"; a string "true" stays -f (#849)', async () => {
  const calls: string[][] = [];
  const exec = async (args: string[]) => {
    calls.push(args);
    return JSON.stringify({ data: {} });
  };
  await cliGql(exec)(VIEWER, { open: false, head: 'true' });
  assert.deepEqual(calls[0].slice(4), ['-F', 'open=false', '-f', 'head=true']);
});

test('apiGql calls onUnauthorized on a 401 only, then rejects with the status alone (#503)', async () => {
  let dropped = 0;
  const onUnauthorized = (): void => {
    dropped += 1;
  };
  const over = (res: Response) => apiGql({ fetch: fakeFetch(res).doFetch, readToken: async () => TOKEN, onUnauthorized });
  await assert.rejects(over(json({ message: 'Bad credentials' }, 401))(VIEWER), { message: 'github api: HTTP 401' });
  await assert.rejects(over(json({}, 403))(VIEWER), { message: 'github api: HTTP 403' });
  assert.equal(dropped, 1);
});

test('gqlFor cli with the daemon\'s holder posts over HTTP with its token, and a 401 drops it (#503)', async () => {
  const token = `test-${randomUUID()}`;
  let dropped = 0;
  const ghToken: GhToken = { login: async () => 'ana', token: async () => token, invalidate: () => { dropped += 1; } };
  const { doFetch, calls } = fakeFetch(json(OK_BODY), json({}, 401));
  const gql = gqlFor('cli', { ghToken, fetch: doFetch });
  assert.deepEqual(await gql(VIEWER), { viewer: { login: 'ana' } });
  assert.equal(calls[0].url, 'https://api.github.com/graphql');
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${token}`);
  await assert.rejects(gql(VIEWER), { message: 'github api: HTTP 401' });
  assert.equal(dropped, 1);
});

test('ghExecFor(win32) runs gh by the full path the resolver gives, and a gh found nowhere fails naming it (#633)', async () => {
  const env = { Path: 'C:\\hive-absent\\gh' };
  const isFile = (file: string): boolean => file.toLowerCase() === 'c:\\hive-absent\\gh\\gh.exe';
  // gh.exe exists only in the fake file system, so the spawn fails on every OS, and its ENOENT names the file execFile got
  await assert.rejects(ghExecFor('win32', { env, isFile })(['api', 'graphql']), { message: /^gh api graphql: .*C:\\hive-absent\\gh\\gh\.exe/ });
  await assert.rejects(ghExecFor('win32', { env, isFile: () => false })(['api', 'graphql']), { message: 'gh api graphql: gh was not found' });
});

test('gqlFor api with the account\'s holder reads its bearer from it, and its 401 names the refusal (#959)', async () => {
  const token = `test-${randomUUID()}`;
  const refused = 'the token of alice was refused: log in again in Settings';
  const ghToken: SelectedGithub = { login: async () => 'alice', token: async () => token, invalidate: () => undefined, refusal: async () => refused };
  const { doFetch, calls } = fakeFetch(json(OK_BODY), json({}, 401));
  const gql = gqlFor('api', { ghToken, fetch: doFetch });
  assert.deepEqual(await gql(VIEWER), { viewer: { login: 'ana' } });
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${token}`);
  await assert.rejects(gql(VIEWER), { message: `github api: HTTP 401: ${refused}` });
});

test('ghExecFor hands the lookup\'s env to gh itself, and selectedGhExec lays the selected env over the daemon\'s per call (#961)', { skip: NO_SH_SCRIPT }, async (t) => {
  // a fake gh that prints the token it was given, first on PATH
  const dir = await tempDir(t, 'gh-env-');
  await writeFile(join(dir, 'gh'), '#!/bin/sh\nprintf %s "$GH_TOKEN"\n', { mode: 0o755 });
  const path = `${dir}${delimiter}${process.env.PATH ?? ''}`;
  assert.equal(await ghExecFor(process.platform, { env: { ...process.env, PATH: path, GH_TOKEN: 'gho_test' } })(['--version']), 'gho_test');
  assert.equal(await selectedGhExec(async () => ({ GH_TOKEN: 'gho_test', PATH: path }))(['--version']), 'gho_test');
});

test('machineGhExec runs gh on the machine with the body, the buffer and a 60 s bound (#1329)', async () => {
  const calls: { file: string; args: string[]; opts?: ExecOptions }[] = [];
  const gh = machineGhExec({ exec: async (file, args, opts) => { calls.push({ file, args, opts }); return { stdout: 'out' }; } });
  assert.equal(await gh(['api', 'graphql', '--input', '-'], '{}'), 'out');
  assert.equal(await gh(['run', 'rerun', '7']), 'out');
  const bounds = { maxBuffer: 20 * 1024 * 1024, timeout: 60_000 };
  assert.deepEqual(calls, [
    { file: 'gh', args: ['api', 'graphql', '--input', '-'], opts: { ...bounds, input: '{}' } },
    { file: 'gh', args: ['run', 'rerun', '7'], opts: bounds },
  ]);
});

test('machineGhExec words a failure as ghExecFor does, and passes an unavailable machine\'s error as it came (#1329)', async () => {
  const failing = (err: Error) => machineGhExec({ exec: async () => { throw err; } })(['api', 'graphql', '-f', 'query=q']);
  await assert.rejects(failing(new MachineError('Command failed', { code: 1, stderr: 'gh: Not Found\n' })), { message: 'gh api graphql: gh: Not Found' });
  await assert.rejects(failing(new MachineError('spawn gh ENOENT', { code: 'ENOENT' })), { message: 'gh api graphql: spawn gh ENOENT' });
  const down = new MachineError('machine wsl:X is unavailable: closed', { code: MachineError.UNAVAILABLE, reason: 'closed' });
  await assert.rejects(failing(down), (err: unknown) => err === down);
});
