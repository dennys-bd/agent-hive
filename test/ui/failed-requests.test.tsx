import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { postJson } from '@/lib/api';
import { failureOf, noteFailure, resetFailures } from '@/lib/failed-requests';
import { jsonResponse } from '../fakes';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterEach(() => { resetFailures(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test('failureOf answers the newest request that failed with that very text', () => {
  noteFailure('boom', { path: '/a', status: 500 });
  noteFailure('boom', { path: '/b', status: 409 });
  noteFailure('other', { path: '/c', status: 400 });
  expect(failureOf('boom')).toEqual({ path: '/b', status: 409 });
  expect(failureOf('boo')).toBeUndefined();
  expect(failureOf('')).toBeUndefined();
});

test('a failure older than 10 seconds, or behind 20 newer ones, is forgotten', () => {
  noteFailure('old', { path: '/a', status: 500 });
  vi.setSystemTime(Date.now() + 10_000);
  expect(failureOf('old')).toEqual({ path: '/a', status: 500 });
  vi.setSystemTime(Date.now() + 1);
  expect(failureOf('old')).toBeUndefined();
  noteFailure('first', { path: '/a', status: 500 });
  for (let i = 0; i < 20; i += 1) noteFailure(`n${i}`, { path: '/n', status: 500 });
  expect(failureOf('first')).toBeUndefined();
});

test('a refused request is noted with its path, without the query, and its status; one whose answer names no URL is not', async () => {
  const refused = Object.defineProperty(jsonResponse({ error: 'already running' }, 409), 'url', { value: 'http://127.0.0.1:4000/tasks/local%3A2?x=1' });
  vi.stubGlobal('fetch', vi.fn(async () => refused));
  await expect(postJson('/tasks/local%3A2')).rejects.toThrow('already running');
  expect(failureOf('already running')).toEqual({ path: '/tasks/local%3A2', status: 409 });
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'no url' }, 500)));
  await expect(postJson('/tasks')).rejects.toThrow('no url');
  expect(failureOf('no url')).toBeUndefined();
});
