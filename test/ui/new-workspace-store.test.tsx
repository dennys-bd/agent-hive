import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MESSAGES, setLanguage } from '@/i18n';
import { clearNewWorkspace, hideNewWorkspace, type NewWorkspaceEvent, onNewWorkspace, openNewWorkspace, resetNewWorkspace, retryCreation, startCreation, useIsFresh, useNewWorkspace } from '@/lib/new-workspace';
import { causeOf, problemLine, pushFailureText, remoteFailureText } from '@/lib/new-workspace-words';
import type { NewRemote } from '../../src/new-workspace-types';
import { type Answers, serve } from './machines-fixtures';

const REMOTE: NewRemote = { account: { host: 'github.com', login: 'ana', from: 'hive' }, owner: 'ana', repository: 'api', isPrivate: true };
const FORM = { name: 'api', parent: '~/dev', machine: 'local' as const };
const PLACE = { path: '/home/u/dev/api', machine: 'local' };
const URL_OF = 'https://github.com/ana/api';
const OK: Answers = {
  'POST /new-workspace/folder': { body: PLACE }, 'POST /new-workspace/workspace': { body: { ok: true } },
  'POST /new-workspace/remote': { body: { url: URL_OF } }, 'POST /new-workspace/push': { body: { url: URL_OF } },
};
const refused = (failure: object) => ({ status: 409, body: { error: 'no', code: 'remote_refused', failure } });
const POSTS = Object.keys(OK);

let events: NewWorkspaceEvent[] = [];
let off = (): void => undefined;
beforeEach(() => { setLanguage('en'); events = []; off = onNewWorkspace((event) => { events.push(event); }); });
afterEach(() => { off(); resetNewWorkspace(); vi.unstubAllGlobals(); });
const store = () => renderHook(() => useNewWorkspace()).result;
const phase = async (result: ReturnType<typeof store>, wanted: string): Promise<void> => { await waitFor(() => expect(result.current?.phase).toBe(wanted)); };

test('a local creation runs the first two steps and says it saved, then ended (#1400)', async () => {
  const { asked, bodies } = serve({ ...OK });
  const result = store();
  act(() => { openNewWorkspace(); startCreation(FORM); });
  await phase(result, 'done');
  expect(asked).toEqual(POSTS.slice(0, 2));
  expect(bodies).toEqual([FORM, { name: 'api', ...PLACE }]);
  expect(events.map((event) => event.kind)).toEqual(['saved', 'ended']);
  expect(renderHook(() => useIsFresh('api')).result.current).toBe(true);
});

test('with a remote the four steps run in order; a retry starts at the failed one (#1400)', async () => {
  const answers: Answers = { ...OK, 'POST /new-workspace/remote': refused({ code: 'permission' }) };
  const { asked, bodies } = serve(answers);
  const result = store();
  act(() => { openNewWorkspace(); startCreation({ ...FORM, remote: REMOTE }); });
  await phase(result, 'failed');
  expect([result.current?.at, result.current?.failure]).toEqual(['remote', { code: 'permission' }]);
  answers['POST /new-workspace/remote'] = OK['POST /new-workspace/remote'];
  answers['POST /new-workspace/push'] = refused({ code: 'silent' });
  act(() => { retryCreation({ ...REMOTE, owner: 'acme' }); });
  await waitFor(() => expect(result.current?.at).toBe('push'));
  await phase(result, 'failed');
  answers['POST /new-workspace/push'] = OK['POST /new-workspace/push'];
  act(() => { retryCreation(); });
  await phase(result, 'done');
  expect(asked).toEqual([...POSTS.slice(0, 3), POSTS[2], POSTS[3], POSTS[3]]);
  expect(bodies[3]).toEqual({ workspace: 'api', remote: { ...REMOTE, owner: 'acme' } });
});

test('adopt goes only to the repository whose last try got no answer (#1400)', async () => {
  const { bodies } = serve({ ...OK, 'POST /new-workspace/remote': refused({ code: 'silent' }) });
  const result = store();
  act(() => { openNewWorkspace(); startCreation({ ...FORM, remote: REMOTE }); });
  await phase(result, 'failed');
  act(() => { retryCreation(); });
  await waitFor(() => expect(bodies).toHaveLength(4));
  await phase(result, 'failed');
  act(() => { retryCreation({ ...REMOTE, repository: 'web' }); });
  await waitFor(() => expect(bodies).toHaveLength(5));
  expect(bodies.slice(2).map((body) => (body as { adopt?: true }).adopt)).toEqual([undefined, true, undefined]);
});

test('a try that never reached the host keeps what the one before it may have created (#1400)', async () => {
  const answers: Answers = { ...OK, 'POST /new-workspace/remote': refused({ code: 'silent' }) };
  const { bodies } = serve(answers);
  const result = store();
  act(() => { openNewWorkspace(); startCreation({ ...FORM, remote: REMOTE }); });
  await phase(result, 'failed');
  answers['POST /new-workspace/remote'] = { status: 409, body: { error: 'the machine is stopped' } };
  act(() => { retryCreation(); });
  await phase(result, 'failed');
  act(() => { retryCreation(); });
  await phase(result, 'failed');
  expect(bodies.slice(2).map((body) => (body as { adopt?: true }).adopt)).toEqual([undefined, true, true]);
});

test('a refused folder brings the form back with its problems, and a refused save keeps the folder (#1400)', async () => {
  const answers: Answers = { ...OK, 'POST /new-workspace/folder': { status: 409, body: { error: 'x', problems: [{ code: 'not_empty' }] } } };
  const { asked } = serve(answers);
  const result = store();
  act(() => { openNewWorkspace(); startCreation(FORM); });
  await phase(result, 'form');
  await waitFor(() => expect(result.current?.failure).toEqual({ code: 'folder', problems: [{ code: 'not_empty' }] }));
  answers['POST /new-workspace/folder'] = OK['POST /new-workspace/folder'];
  answers['POST /new-workspace/workspace'] = { status: 400, body: { error: 'the source is down' } };
  act(() => { startCreation(FORM); });
  await phase(result, 'failed');
  expect([result.current?.at, result.current?.failure]).toEqual(['workspace', { code: 'error', words: 'the source is down' }]);
  answers['POST /new-workspace/workspace'] = OK['POST /new-workspace/workspace'];
  act(() => { retryCreation(); });
  await phase(result, 'done');
  expect(asked.filter((route) => route === POSTS[0])).toHaveLength(2);
});

test('hidden while it creates it goes on, opening it again shows it, and only one runs at a time (#1400)', async () => {
  let settle = (_reply: { body: unknown }): void => undefined;
  const { asked } = serve({ ...OK, 'POST /new-workspace/folder': new Promise((resolve) => { settle = resolve; }) });
  const result = store();
  act(() => { openNewWorkspace(); startCreation(FORM); });
  act(() => { hideNewWorkspace(); });
  expect(result.current).toMatchObject({ isOpen: false, phase: 'creating' });
  act(() => { openNewWorkspace(); startCreation({ ...FORM, name: 'web' }); });
  expect(result.current).toMatchObject({ isOpen: true, phase: 'creating', form: FORM });
  await act(async () => { settle({ body: PLACE }); });
  await phase(result, 'done');
  expect(asked).toEqual(POSTS.slice(0, 2));
  act(() => { clearNewWorkspace(); });
  expect(result.current).toBeUndefined();
});

test('the words: each problem and failure names its folder, machine, host and account (#1400)', () => {
  const at = { machine: 'local' as const, folder: '/opt' };
  expect(problemLine({ code: 'denied' }, at)).toBe('could not create the folder: you cannot write to `/opt`');
  expect(problemLine({ code: 'folder_used', workspace: 'hive' }, at)).toBe('the workspace hive already uses this folder');
  expect(problemLine({ code: 'machine', reason: 'stopped' }, { ...at, machine: 'wsl:Ubuntu' })).toBe('Ubuntu is stopped: run `wsl -d Ubuntu` on Windows');
  expect(causeOf({ code: 'permission' }, REMOTE)).toBe('GitHub does not let ana create repositories in ana.');
  expect(remoteFailureText({ code: 'taken' }, REMOTE)).toBe('ana/api already exists on GitHub. The folder and the workspace stay: change the account, the owner or the name and try again.');
  expect(remoteFailureText({ code: 'silent' }, REMOTE)).toBe('GitHub did not answer. The folder and the workspace stay: try again.');
  expect(pushFailureText({ code: 'refused', words: 'denied' }, REMOTE)).toMatch(/^GitHub refused the push: denied /);
});

test('every new key exists in both languages with the same placeholders (#1400)', () => {
  const names = (text: string): string[] => [...text.matchAll(/\{\w+\}/g)].map(([name]) => name).sort();
  const keys = (Object.keys(MESSAGES.en) as (keyof typeof MESSAGES.en)[]).filter((key) => key.startsWith('newWorkspace.') || key.startsWith('activityHome.fresh.'));
  expect(keys.length).toBeGreaterThan(80);
  for (const key of keys) expect(names(MESSAGES.pt[key]), key).toEqual(names(MESSAGES.en[key]));
});
