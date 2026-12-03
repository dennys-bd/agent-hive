import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestTimesOfNotes, threadsOf } from '../../src/gitlab/threads.js';
import { withRequestTimes } from '../../src/pr-github.js';
import type { LineAnchor } from '../../src/types.js';

const HEAD = 'a'.repeat(40);
const OLDER = 'c'.repeat(40);
const T1 = '2026-10-05T09:00:00.000Z';
const T2 = '2026-10-05T10:00:00.000Z';
const T3 = '2026-10-05T11:00:00.000Z';
// A text position on a.txt's new line 3 at HEAD, as GitLab's REST discussions answer it
const position = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  position_type: 'text', old_path: 'a.txt', new_path: 'a.txt', head_sha: HEAD, old_line: null, new_line: 3, line_range: null, ...extra,
});
const note = (id: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, type: 'DiffNote', body: `note ${id}`, author: { username: 'bob' }, created_at: T1, system: false, resolvable: true, resolved: false, position: position(), ...extra,
});
const discussion = (id: string, notes: unknown[]): Record<string, unknown> => ({ id, individual_note: false, notes });
const anchorAt = (extra: Record<string, unknown>): LineAnchor | undefined => threadsOf([discussion('d1', [note(1, { position: position(extra) })])], HEAD).threads[0]?.anchor;
const systemNote = (body: string, at: string): Record<string, unknown> => ({
  id: 'n', individual_note: true, notes: [{ id: 9, type: null, body, author: { username: 'ana' }, created_at: at, system: true, resolvable: false }],
});

test('threadsOf anchors a text note on the new side when it has a new line, else the old; a line_range starts it; a context line reads new (#1058)', () => {
  assert.deepEqual(anchorAt({}), { path: 'a.txt', side: 'new', start: 3, end: 3 });
  assert.deepEqual(anchorAt({ new_line: null, old_line: 4 }), { path: 'a.txt', side: 'old', start: 4, end: 4 });
  assert.deepEqual(anchorAt({ old_line: 4, new_line: 5 }), { path: 'a.txt', side: 'new', start: 5, end: 5 }, 'a context line has both');
  const range = { start: { line_code: 'x_5_5', type: 'new', old_line: null, new_line: 5 }, end: { line_code: 'x_7_7', type: 'new', old_line: null, new_line: 7 } };
  assert.deepEqual(anchorAt({ new_line: 7, line_range: range }), { path: 'a.txt', side: 'new', start: 5, end: 7 });
  assert.deepEqual(anchorAt({ old_path: 'gone.txt', new_path: 'gone.txt', new_line: null, old_line: 2 }), { path: 'gone.txt', side: 'old', start: 2, end: 2 });
});

test('threadsOf reads resolvable diff discussions only: a file note at 0 to 0, an image or lineless note skipped by name, system notes no comments (#1058)', () => {
  const skipped: string[] = [];
  const read = threadsOf([
    discussion('d1', [note(1), note(2, { type: null, body: 'added 1 commit', system: true, resolvable: false, position: undefined }), note(3, { author: { username: 'ana' }, created_at: T2 })]),
    discussion('d2', [note(4, { position: position({ position_type: 'file', old_path: 'b.txt', new_path: 'b.txt', new_line: null }) })]),
    discussion('d3', [note(5, { position: position({ position_type: 'image', new_line: null }) })]),
    discussion('d4', [note(6, { type: null, resolvable: false, position: undefined })]),
    discussion('d5', [note(7, { type: 'DiscussionNote', position: undefined })]),
    discussion('d6', [note(8, { position: position({ new_line: null }) })]),
  ], HEAD, (reason) => skipped.push(reason));
  assert.deepEqual(read, {
    truncated: false,
    threads: [
      {
        id: 'd1', anchor: { path: 'a.txt', side: 'new', start: 3, end: 3 }, outdated: false, resolved: false, subject: 'line', more: false,
        comments: [{ id: '1', author: 'bob', at: T1, text: 'note 1' }, { id: '3', author: 'ana', at: T2, text: 'note 3' }],
      },
      {
        id: 'd2', anchor: { path: 'b.txt', side: 'new', start: 0, end: 0 }, outdated: false, resolved: false, subject: 'file', more: false,
        comments: [{ id: '4', author: 'bob', at: T1, text: 'note 4' }],
      },
    ],
  });
  assert.deepEqual(skipped, ['image position', 'no line']);
});

test('threadsOf: resolved only when every resolvable note is, outdated when placed on another head, 101 threads keep the first 100 (#1058)', () => {
  const one = (notes: unknown[]) => threadsOf([discussion('d1', notes)], HEAD).threads[0];
  assert.equal(one([note(1, { resolved: true }), note(2)])?.resolved, false, 'one resolvable note unresolved');
  assert.equal(one([note(1, { resolved: true }), note(2, { resolved: true })])?.resolved, true);
  assert.equal(one([note(1, { position: position({ head_sha: OLDER }) })])?.outdated, true);
  assert.equal(one([note(1)])?.outdated, false);
  const many = (n: number): unknown[] => Array.from({ length: n }, (_, i) => discussion(`d${i + 1}`, [note(i + 1)]));
  const cut = threadsOf(many(101), HEAD);
  assert.deepEqual([cut.threads.length, cut.truncated, cut.threads[0]?.id, cut.threads.at(-1)?.id], [100, true, 'd1', 'd100']);
  assert.equal(threadsOf(many(100), HEAD).truncated, false);
});

test('requestTimesOfNotes reads each phrasing of a review request\'s system note, oldest first, so withRequestTimes keeps the latest (#1058)', () => {
  const times = requestTimesOfNotes([
    systemNote('requested review from @bob, @caio, and @dora', T3),
    systemNote('requested review from @bob', T1),
    systemNote('requested review from @caio and @dora', T2),
    systemNote('removed review request for @bob', T3),
    discussion('d1', [note(1, { body: 'requested review from @ana' })]),
  ]);
  assert.deepEqual(times, [
    { reviewer: 'bob', team: false, at: T1 }, { reviewer: 'caio', team: false, at: T2 }, { reviewer: 'dora', team: false, at: T2 },
    { reviewer: 'bob', team: false, at: T3 }, { reviewer: 'caio', team: false, at: T3 }, { reviewer: 'dora', team: false, at: T3 },
  ]);
  const requests = [{ reviewer: 'bob', team: false, viewer: false }, { reviewer: 'ana', team: false, viewer: true }];
  assert.deepEqual(withRequestTimes(requests, times), [{ reviewer: 'bob', team: false, viewer: false, at: T3 }, { reviewer: 'ana', team: false, viewer: true }]);
});
