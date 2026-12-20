import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { claudeCredential, clickupCredential, credentialsPath, githubLoginsStored, gitlabCredential, jiraCredential, readCredentials, removeClaudeCredential, removeClickupCredential, removeGithubCredential, removeGitlabCredential, removeJiraCredential, renewClickupName, renewJiraName, saveClaudeCredential, saveGithubCredential, saveGitlabCredential, saveJiraCredential, updateClickupCredentials, writeCredentials } from '../src/credentials.js';
import { tempDir, type AfterHost } from './temp-dir.js';
import { assertMode } from './posix-only.js';

const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;
const GH = { ana: { token: 'gho_x' } };

/** An isolated config home: XDG_CONFIG_HOME is the documented override, so the tests need no variable of their own. */
async function configHome(t: AfterHost): Promise<NodeJS.ProcessEnv> {
  return { XDG_CONFIG_HOME: await tempDir(t, 'cred-') };
}

test('credentialsPath is <XDG_CONFIG_HOME>/agent-hive/credentials.json, and ~/.config when the variable is unset, empty or relative', () => {
  assert.equal(credentialsPath({ XDG_CONFIG_HOME: '/x/cfg' }), join('/x/cfg', 'agent-hive', 'credentials.json'));
  assert.match(credentialsPath({ HOME: '/home/u' }), /[/\\]\.config[/\\]agent-hive[/\\]credentials\.json$/);
  assert.match(credentialsPath({ XDG_CONFIG_HOME: '', HOME: '/home/u' }), /[/\\]\.config[/\\]agent-hive[/\\]credentials\.json$/, 'an empty value is unset, not the cwd');
  assert.match(
    credentialsPath({ XDG_CONFIG_HOME: 'relative/cfg', HOME: '/home/u' }),
    /[/\\]\.config[/\\]agent-hive[/\\]credentials\.json$/,
    'a relative value is ignored, not resolved against cwd',
  );
});

test('a missing file, an unreadable one and a corrupt one all read as not logged in, never as a boot failure', async (t) => {
  const env = await configHome(t);
  assert.deepEqual(await readCredentials(env), {});
  const path = credentialsPath(env);
  await writeCredentials({}, env); // creates the directory
  await writeFile(path, '{not json');
  assert.deepEqual(await readCredentials(env), {});
  await writeFile(path, '"a string"');
  assert.deepEqual(await readCredentials(env), {}, 'valid JSON that is not an object is still not a credential');
  assert.deepEqual(await readCredentials({ XDG_CONFIG_HOME: join(path, 'not-a-dir') }), {});
});

test('writeCredentials round-trips one key per provider and replaces the whole file', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH }, env);
  assert.deepEqual(await readCredentials(env), { github: GH });
  await writeCredentials({ ...(await readCredentials(env)), github: { bia: { token: 'gho_second' } } }, env);
  assert.deepEqual(await readCredentials(env), { github: { bia: { token: 'gho_second' } } });
  assert.equal((await readFile(credentialsPath(env), 'utf8')).endsWith('\n'), true);
});

test('the directory is 0700 and the file 0600', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH }, env);
  const path = credentialsPath(env);
  await assertMode(t, path, OWNER_ONLY_FILE); // win32: no POSIX mode bits
  await assertMode(t, dirname(path), OWNER_ONLY_DIR); // win32: no POSIX mode bits
});

test('a pre-planted file at the old fixed temp-file name is never written through: the real temp name is unique', async (t) => {
  const env = await configHome(t);
  const path = credentialsPath(env);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, 'planted', { mode: 0o666 }); // the fixed name a previous implementation reused
  await writeCredentials({ github: GH }, env);
  await assertMode(t, path, OWNER_ONLY_FILE, 'credentials.json got its own 0600, not the planted file\'s mode'); // win32: no POSIX mode bits
  assert.deepEqual(await readCredentials(env), { github: GH });
});

test('a stored mcp map keeps each well-formed value and drops a malformed entry in place; a map that is no object is dropped whole (#333)', async (t) => {
  const env = await configHome(t);
  const path = credentialsPath(env);
  await writeCredentials({}, env); // creates the directory
  await writeFile(path, JSON.stringify({ github: GH, mcp: { docs: { value: 'Bearer t0k' }, bad: { value: 7 }, worse: 'x' } }));
  assert.deepEqual(await readCredentials(env), { github: GH, mcp: { docs: { value: 'Bearer t0k' } } }, 'a non-string value must never reach a header');
  await writeFile(path, JSON.stringify({ asana: { token: 'sibling' }, mcp: ['x'] }));
  assert.deepEqual(await readCredentials(env), { asana: { token: 'sibling' } });
});

const ANA = { email: 'ana@example.com', token: 'fake-jira-token-1', accountId: 'acc-1' };
const BOB = { email: 'bob@example.com', token: 'fake-jira-token-2', accountId: 'acc-2' };

test('a jira credential round-trips by site, keeps every sibling key and is owner-only (#816)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH, mcp: { srv: { value: 'v' } } }, env);
  assert.equal(await jiraCredential('a.atlassian.net', env), undefined);
  await saveJiraCredential('a.atlassian.net', ANA, env);
  await saveJiraCredential('b.atlassian.net', BOB, env);
  assert.deepEqual(await jiraCredential('a.atlassian.net', env), ANA);
  assert.deepEqual(await jiraCredential('b.atlassian.net', env), BOB);
  await assertMode(t, credentialsPath(env), OWNER_ONLY_FILE);
  await removeJiraCredential('a.atlassian.net', env);
  assert.equal(await jiraCredential('a.atlassian.net', env), undefined);
  assert.deepEqual(await readCredentials(env), { github: GH, mcp: { srv: { value: 'v' } }, jira: { 'b.atlassian.net': BOB } });
});

test('removing a site with no login writes nothing, so an unreadable file is never rewritten without its other logins (#817)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  await writeFile(credentialsPath(env), 'not json');
  await removeJiraCredential('a.atlassian.net', env);
  assert.equal(await readFile(credentialsPath(env), 'utf8'), 'not json');
});

test('a stored jira map keeps each well-formed site and drops a malformed entry in place; a map that is no object is dropped whole (#816)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  const path = credentialsPath(env);
  await writeFile(path, JSON.stringify({ github: GH, jira: { 'ok.atlassian.net': ANA, 'bad1': { ...ANA, token: 7 }, 'bad2': 'x', 'bad3': { email: 'a' } } }));
  assert.deepEqual(await readCredentials(env), { github: GH, jira: { 'ok.atlassian.net': ANA } });
  await writeFile(path, JSON.stringify({ jira: ['x'] }));
  assert.deepEqual(await readCredentials(env), {});
  await writeFile(path, JSON.stringify({ jira: 'x' }));
  assert.deepEqual(await readCredentials(env), {});
});

test('a stored jira displayName round-trips, a non-string one is dropped with the login kept (#820)', async (t) => {
  const env = await configHome(t);
  await saveJiraCredential('acme.example', { ...ANA, displayName: 'Ana Lima' }, env);
  assert.deepEqual(await jiraCredential('acme.example', env), { ...ANA, displayName: 'Ana Lima' });
  await writeFile(credentialsPath(env), JSON.stringify({ jira: { 'acme.example': { ...ANA, displayName: 7 } } }));
  assert.deepEqual(await jiraCredential('acme.example', env), ANA);
});

test('renewJiraName rewrites a different name only, and gives a site with no login none (#820)', async (t) => {
  const env = await configHome(t);
  await saveJiraCredential('acme.example', { ...ANA, displayName: 'Ana Lima' }, env);
  const before = await readFile(credentialsPath(env), 'utf8');
  await renewJiraName('acme.example', 'Ana Lima', env);
  assert.equal(await readFile(credentialsPath(env), 'utf8'), before, 'the same name writes nothing');
  await renewJiraName('acme.example', 'Ana L.', env);
  assert.deepEqual(await jiraCredential('acme.example', env), { ...ANA, displayName: 'Ana L.' });
  await renewJiraName('other.example', 'Bea', env);
  assert.equal(await jiraCredential('other.example', env), undefined);
});

test('concurrent credential updates are serialized: a name renewal never writes an older token back (#820)', async (t) => {
  const env = await configHome(t);
  await saveJiraCredential('acme.example', { ...ANA, displayName: 'Ana Lima' }, env);
  await Promise.all([renewJiraName('acme.example', 'Ana L.', env), saveJiraCredential('acme.example', { ...ANA, token: 'fake-token-new', displayName: 'Ana L.' }, env)]);
  assert.deepEqual(await jiraCredential('acme.example', env), { ...ANA, token: 'fake-token-new', displayName: 'Ana L.' });
});

const WORK = { token: 'fake-claude-token-1' };
const OTHER = { token: 'fake-claude-token-2' };

test('a claude credential round-trips by account name, own entries only, keeps every sibling key and is owner-only (#952)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH }, env);
  assert.equal(await claudeCredential('work', env), undefined);
  await saveClaudeCredential('work', WORK, env);
  await saveClaudeCredential('other', OTHER, env);
  assert.deepEqual(await claudeCredential('work', env), WORK);
  assert.equal(await claudeCredential('toString', env), undefined, 'an inherited name is no account');
  await assertMode(t, credentialsPath(env), OWNER_ONLY_FILE); // win32: no POSIX mode bits
  assert.deepEqual(await readCredentials(env), { github: GH, claude: { work: WORK, other: OTHER } });
});

test('a stored claude map keeps each well-formed account and drops a malformed entry in place; a map that is no object is dropped whole (#952)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  const path = credentialsPath(env);
  await writeFile(path, JSON.stringify({ github: GH, claude: { work: WORK, bad1: { token: 7 }, bad2: 'x', bad3: {} } }));
  assert.deepEqual(await readCredentials(env), { github: GH, claude: { work: WORK } }, 'a non-string token must never reach an env var');
  await writeFile(path, JSON.stringify({ github: GH, claude: 'x' }));
  assert.deepEqual(await readCredentials(env), { github: GH });
  await writeFile(path, JSON.stringify({ claude: ['x'] }));
  assert.deepEqual(await readCredentials(env), {});
});

test('removeClaudeCredential leaves the other accounts and every other provider; an absent name writes nothing (#952)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH, jira: { 'a.atlassian.net': ANA }, claude: { work: WORK, other: OTHER } }, env);
  await removeClaudeCredential('work', env);
  assert.deepEqual(await readCredentials(env), { github: GH, jira: { 'a.atlassian.net': ANA }, claude: { other: OTHER } });
  await writeFile(credentialsPath(env), 'not json');
  await removeClaudeCredential('work', env);
  assert.equal(await readFile(credentialsPath(env), 'utf8'), 'not json', 'an unreadable file is never rewritten without its other logins');
});

const GH_ALICE = { token: 'fake-github-token-1' };
const GH_BOB = { token: 'fake-github-token-2' };

test('the single github entry of before #959 reads as an empty map, every other key kept (#959)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  await writeFile(credentialsPath(env), JSON.stringify({ github: { token: 'gho_x', login: 'ana' }, jira: { 'a.atlassian.net': ANA }, claude: { work: WORK } }));
  assert.deepEqual(await readCredentials(env), { github: {}, jira: { 'a.atlassian.net': ANA }, claude: { work: WORK } });
});

test('a malformed github login is dropped entry by entry, siblings kept; a github that is no object is dropped whole (#959)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  const path = credentialsPath(env);
  await writeFile(path, JSON.stringify({ asana: { token: 'sibling-token' }, github: { ana: { token: 'gho_x' }, bia: { token: { evil: true } }, caio: 'x' } }));
  assert.deepEqual(await readCredentials(env), { asana: { token: 'sibling-token' }, github: GH }, 'a non-string token must never reach the Authorization header');
  await writeFile(path, JSON.stringify({ asana: { token: 'sibling-token' }, github: 'gho_x' }));
  assert.deepEqual(await readCredentials(env), { asana: { token: 'sibling-token' } });
});

test('saveGithubCredential keys by login: a second save of a login replaces its token, another login adds an entry (#959)', async (t) => {
  const env = await configHome(t);
  await saveGithubCredential('alice', { token: 'gho_first' }, env);
  await saveGithubCredential('alice', GH_ALICE, env);
  await saveGithubCredential('bob', GH_BOB, env);
  assert.deepEqual(await readCredentials(env), { github: { alice: GH_ALICE, bob: GH_BOB } });
  assert.deepEqual(await githubLoginsStored(env), ['alice', 'bob']);
  await assertMode(t, credentialsPath(env), OWNER_ONLY_FILE); // win32: no POSIX mode bits
});

test('removeGithubCredential keeps the other logins and every other key and answers true; an absent login answers false and writes nothing (#959)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: { alice: GH_ALICE, bob: GH_BOB }, jira: { 'a.atlassian.net': ANA }, claude: { work: WORK } }, env);
  assert.equal(await removeGithubCredential('alice', env), true);
  assert.deepEqual(await readCredentials(env), { github: { bob: GH_BOB }, jira: { 'a.atlassian.net': ANA }, claude: { work: WORK } });
  const before = await readFile(credentialsPath(env), 'utf8');
  assert.equal(await removeGithubCredential('carol', env), false);
  assert.equal(await removeGithubCredential('toString', env), false, 'own entries only');
  assert.equal(await readFile(credentialsPath(env), 'utf8'), before, 'nothing written');
});

const GL = { token: 'fake-gitlab-token-1', username: 'ana', expiresAt: '2027-01-31' };
const GL_SELF = { token: 'fake-gitlab-token-2', username: 'bob' };

test('a stored gitlab map keeps each well-formed host, drops an entry whose token or username is no string, and a non-string expiresAt alone; a map that is no object is dropped whole (#1048)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  const path = credentialsPath(env);
  await writeFile(path, JSON.stringify({
    github: GH,
    gitlab: { 'gitlab.com': GL, 'git.example.com': { ...GL_SELF, expiresAt: 7 }, bad1: { ...GL, token: 7 }, bad2: { token: 'x' }, bad3: { ...GL, username: { evil: true } }, bad4: 'x' },
  }));
  assert.deepEqual(await readCredentials(env), { github: GH, gitlab: { 'gitlab.com': GL, 'git.example.com': GL_SELF } }, 'a non-string token must never reach the Authorization header');
  await writeFile(path, JSON.stringify({ github: GH, gitlab: ['x'] }));
  assert.deepEqual(await readCredentials(env), { github: GH });
  await writeFile(path, JSON.stringify({ gitlab: 'x' }));
  assert.deepEqual(await readCredentials(env), {});
});

test('saveGitlabCredential keys by host, a second save replaces the whole entry, gitlabCredential reads own entries only, and every sibling is kept (#1048)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH, claude: { work: WORK } }, env);
  assert.equal(await gitlabCredential('gitlab.com', env), undefined);
  await saveGitlabCredential('gitlab.com', GL, env);
  await saveGitlabCredential('gitlab.com', GL_SELF, env);
  await saveGitlabCredential('git.example.com', GL, env);
  assert.deepEqual(await gitlabCredential('gitlab.com', env), GL_SELF, 'no expiresAt left over from the first save');
  assert.equal(await gitlabCredential('toString', env), undefined, 'an inherited name is no account');
  assert.deepEqual(await readCredentials(env), { github: GH, claude: { work: WORK }, gitlab: { 'gitlab.com': GL_SELF, 'git.example.com': GL } });
  await assertMode(t, credentialsPath(env), OWNER_ONLY_FILE); // win32: no POSIX mode bits
});

test('removeGitlabCredential keeps the other hosts and every other key and answers true; an unknown host answers false and writes nothing (#1048)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH, claude: { work: WORK }, gitlab: { 'gitlab.com': GL, 'git.example.com': GL_SELF } }, env);
  assert.equal(await removeGitlabCredential('gitlab.com', env), true);
  assert.deepEqual(await readCredentials(env), { github: GH, claude: { work: WORK }, gitlab: { 'git.example.com': GL_SELF } });
  const before = await readFile(credentialsPath(env), 'utf8');
  assert.equal(await removeGitlabCredential('code.example.org', env), false);
  assert.equal(await removeGitlabCredential('toString', env), false, 'own entries only');
  assert.equal(await readFile(credentialsPath(env), 'utf8'), before, 'nothing written');
  await writeFile(credentialsPath(env), 'not json');
  assert.equal(await removeGitlabCredential('git.example.com', env), false);
  assert.equal(await readFile(credentialsPath(env), 'utf8'), 'not json', 'an unreadable file is never rewritten without its other logins');
});

const CLICKUP_ANA = { token: 'fake-clickup-token-1', userId: '81000001', name: 'Ana Lima', teamName: 'Acme' };
const CLICKUP_BOB = { token: 'fake-clickup-token-2', userId: '81000002', name: 'Bob Reis', teamName: 'Beta' };

test('a clickup credential round-trips by team, several in one write, keeps every sibling key and is owner-only (#1242, #1243)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({ github: GH, jira: { 'a.atlassian.net': ANA } }, env);
  assert.equal(await clickupCredential('9001', env), undefined);
  await updateClickupCredentials((stored) => {
    assert.deepEqual(stored, {}, 'nothing stored reads as an empty map');
    return { '9001': CLICKUP_ANA, '9002': CLICKUP_ANA };
  }, env);
  await updateClickupCredentials((stored) => ({ ...stored, '9002': CLICKUP_BOB }), env);
  assert.deepEqual(await clickupCredential('9001', env), CLICKUP_ANA);
  assert.deepEqual(await clickupCredential('9002', env), CLICKUP_BOB, 'a second save replaces the entry');
  assert.equal(await clickupCredential('toString', env), undefined, 'own entries only');
  await assertMode(t, credentialsPath(env), OWNER_ONLY_FILE);
  await removeClickupCredential('9001', env);
  assert.deepEqual(await readCredentials(env), { github: GH, jira: { 'a.atlassian.net': ANA }, clickup: { '9002': CLICKUP_BOB } });
});

test('a clickup change that answers undefined writes nothing (#1243)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  await writeFile(credentialsPath(env), 'not json');
  await updateClickupCredentials(() => undefined, env);
  assert.equal(await readFile(credentialsPath(env), 'utf8'), 'not json');
});

test('removing a clickup team that is not stored writes nothing (#1242)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  await writeFile(credentialsPath(env), 'not json');
  await removeClickupCredential('9001', env);
  assert.equal(await readFile(credentialsPath(env), 'utf8'), 'not json');
});

test('a stored clickup map keeps each well-formed team and drops a malformed entry; a map that is no object is dropped whole (#1242)', async (t) => {
  const env = await configHome(t);
  await writeCredentials({}, env);
  const path = credentialsPath(env);
  const { teamName: _none, ...unnamed } = CLICKUP_ANA;
  const bad = { b1: { ...CLICKUP_ANA, token: 7 }, b2: { ...CLICKUP_ANA, userId: 7 }, b3: { ...CLICKUP_ANA, name: null }, b4: 'x', b5: unnamed };
  await writeFile(path, JSON.stringify({ github: GH, clickup: { '9001': CLICKUP_ANA, ...bad } }));
  assert.deepEqual(await readCredentials(env), { github: GH, clickup: { '9001': CLICKUP_ANA } });
  for (const clickup of [['x'], 'x']) {
    await writeFile(path, JSON.stringify({ github: GH, clickup }));
    assert.deepEqual(await readCredentials(env), { github: GH });
  }
});

test('renewClickupName writes only for the same user under another name, and gives a team with no login none (#1247)', async (t) => {
  const env = await configHome(t);
  await updateClickupCredentials(() => ({ '9001': CLICKUP_ANA }), env);
  const before = await readFile(credentialsPath(env), 'utf8');
  await renewClickupName('9001', CLICKUP_ANA.userId, 'Ana Lima', env);
  await renewClickupName('9001', CLICKUP_BOB.userId, 'Bob Reis', env);
  await renewClickupName('9002', CLICKUP_ANA.userId, 'Ana L.', env);
  assert.equal(await readFile(credentialsPath(env), 'utf8'), before);
  await renewClickupName('9001', CLICKUP_ANA.userId, 'Ana L.', env);
  assert.deepEqual(await clickupCredential('9001', env), { ...CLICKUP_ANA, name: 'Ana L.' });
});
