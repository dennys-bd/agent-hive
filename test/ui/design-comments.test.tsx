import { expect, test } from 'vitest';
import { setLanguage } from '@/i18n';
import { fileComments, isOnState, nextPin, recipientOf, targetOf, threadState } from '@/lib/design-comments';
import { EMPTY_REVIEW } from '@/lib/review-view';
import { parseTweaks } from '../../src/design-tweaks';
import { NEW_DESIGN_SESSION, NEW_SESSION } from '../../src/types';
import { area, AT, PATH, REVIEW } from './design-review';
import { SESSION } from './diff-harness';

const ids = (items: { id: string }[]): string[] => items.map((item) => item.id);
const [withAgent, answered] = REVIEW.threads;

test('a file\'s comments: drafts and unresolved threads are open, resolved ones apart, each list by pin; another file\'s and line comments stay out (#113)', () => {
  const { open, resolved } = fileComments(REVIEW, PATH);
  expect(ids(open)).toEqual(['T2', 'T3', 'T4', 'D5']);
  expect(ids(resolved)).toEqual(['T1', 'T6']);
  expect(ids(fileComments(REVIEW, 'other.hv.html').open)).toEqual(['D9']);
  expect(fileComments(EMPTY_REVIEW, PATH)).toEqual({ open: [], resolved: [] });
});

test('each item\'s state: draft, with the agent, replied, agent-resolved, resolved by you or confirmed; a reply after the agent\'s goes back to the agent (#113)', () => {
  const { open, resolved } = fileComments(REVIEW, PATH);
  expect(open.map((c) => c.state)).toEqual(['replied', 'agentDone', 'agent', 'draft']);
  expect(resolved.map((c) => [c.state, c.isConfirmed])).toEqual([['resolved', false], ['resolved', true]]);
  expect(open.find((c) => c.id === 'T4')).toMatchObject({ kind: 'thread', text: 'with the agent', at: AT(1), session: SESSION });
  expect(open.find((c) => c.id === 'D5')).toMatchObject({ kind: 'draft', text: 'a draft', at: undefined, messages: [] });
  expect(threadState({ ...answered, messages: [...answered.messages, { id: 'm7', author: 'user', at: AT(3), text: 'blue' }] })).toBe('agent');
  const failed = { ...withAgent, participants: [], messages: [{ ...withAgent.messages[0], failed: true as const, pending: [NEW_SESSION] }] };
  expect(fileComments({ ...EMPTY_REVIEW, threads: [failed] }, PATH).open[0]).toMatchObject({ state: 'agent', session: NEW_SESSION });
});

// Two designer sessions, the latest first in the list, and a plain one used after both
const sessionOf = (id: string, lastUsedAt: string, extra: { specializedAgent?: string; repo?: true } = {}) => ({ id, lastUsedAt, ...extra });
const PLAIN = sessionOf('plain', 'T9');
const LATEST = sessionOf('latest', 'T5', { specializedAgent: 'hive:designer' });
const OLDER = sessionOf('older', 'T2', { specializedAgent: 'hive:designer' });

test('the default recipient with the agent available: the latest designer session, whatever is in focus and in any order, never one of a removed worktree; else a new one of it (#1266)', () => {
  for (const sessions of [[LATEST, PLAIN, OLDER], [OLDER, PLAIN, LATEST]]) {
    expect(recipientOf({ focused: 'plain', hasDesigner: true, sessions })).toEqual({ session: 'latest', how: 'designer' });
  }
  expect(recipientOf({ focused: 'plain', hasDesigner: true, sessions: [{ ...LATEST, repo: true }, OLDER, PLAIN] })).toEqual({ session: 'older', how: 'designer' });
  expect(recipientOf({ focused: 'plain', hasDesigner: true, sessions: [{ ...LATEST, repo: true }, PLAIN] })).toEqual({ session: NEW_DESIGN_SESSION, how: 'newDesigner' });
  expect(recipientOf({ hasDesigner: true, sessions: [] })).toEqual({ session: NEW_DESIGN_SESSION, how: 'newDesigner' });
});

test('the pick wins over the default, a session or either new one; a session that is gone falls to the default (#113, #1266)', () => {
  const sessions = [LATEST, PLAIN, OLDER];
  for (const picked of ['plain', 'older', NEW_SESSION, NEW_DESIGN_SESSION]) {
    expect(recipientOf({ focused: 'latest', picked, hasDesigner: true, sessions })).toEqual({ session: picked, how: 'picked' });
  }
  expect(recipientOf({ focused: 'plain', picked: 'gone', hasDesigner: true, sessions })).toEqual({ session: 'latest', how: 'designer' });
});

test('without the agent the recipient is the session in focus while it is listed, else a new plain one, a designer session listed or not; a picked new designer session falls to that rule (#113, #1266)', () => {
  const sessions = [LATEST, PLAIN];
  expect(recipientOf({ focused: 'plain', hasDesigner: false, sessions })).toEqual({ session: 'plain', how: 'focus' });
  expect(recipientOf({ focused: 'gone', hasDesigner: false, sessions })).toEqual({ session: NEW_SESSION, how: 'new' });
  expect(recipientOf({ hasDesigner: false, sessions })).toEqual({ session: NEW_SESSION, how: 'new' });
  expect(recipientOf({ focused: 'plain', picked: NEW_SESSION, hasDesigner: false, sessions })).toEqual({ session: NEW_SESSION, how: 'picked' });
  expect(recipientOf({ focused: 'plain', picked: NEW_DESIGN_SESSION, hasDesigner: false, sessions })).toEqual({ session: 'plain', how: 'focus' });
});

test('targetOf heads an element by its selector and an area by its rounded size; nextPin is the file\'s highest pin plus one (#114)', () => {
  setLanguage('pt');
  const rect = { x: 0, y: 0, width: 320.4, height: 179.6 };
  expect(targetOf({ kind: 'element', selector: 'main > h1:nth-of-type(1)', text: 'Hi', rect })).toBe('main > h1:nth-of-type(1)');
  expect(targetOf({ kind: 'area', rect })).toBe('área · 320×180');
  expect(nextPin(fileComments(REVIEW, PATH))).toBe(7); // T6 is the highest, resolved ones included
  expect(nextPin({ open: [], resolved: [] })).toBe(1);
});

test('isOnState: a comment is on the pane\'s state when its viewport, theme and settled tweaks match; a tweak the block no longer has is ignored (#241)', () => {
  const parsed = parseTweaks({ layout: { options: ['board', 'list'], default: 'board' } });
  if (!parsed.ok) throw new Error(parsed.reason);
  const state = { viewport: 'natural', theme: 'dark', schema: parsed.schema, tweaks: { layout: 'list' } } as const;
  expect(isOnState(area(1, PATH, { tweaks: { layout: 'list', gone: 'x' } }), state)).toBe(true);
  expect(isOnState(area(1, PATH), state)).toBe(false); // {}: the default, board
  expect(isOnState(area(1, PATH, { viewport: 'mobile', tweaks: { layout: 'list' } }), state)).toBe(false);
  expect(isOnState(area(1, PATH, { theme: 'light', tweaks: { layout: 'list' } }), state)).toBe(false);
});
