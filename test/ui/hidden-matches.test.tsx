import { expect, test } from 'vitest';
import { hiddenMatchesOf } from '@/lib/hidden-matches';

const HIDDEN = [{ from: 1, to: 6 }, { from: 14, to: 14 }];
const at = (from: number, to = from) => ({ from, to });

test('counts the matches whose lines are all hidden; one that reaches a visible line is visible; none hidden is undefined (#1233)', () => {
  expect(hiddenMatchesOf({ matches: [at(2), at(5, 6), at(6, 7), at(9), at(14)], isReplaceOpen: false }, HIDDEN)).toEqual({ count: 3, isAll: false, isCurrent: false, isReplaceOpen: false });
  expect(hiddenMatchesOf({ matches: [at(9)], isReplaceOpen: true }, HIDDEN)).toBeUndefined();
  expect(hiddenMatchesOf({ matches: [at(2)], isReplaceOpen: true }, [])).toBeUndefined();
  expect(hiddenMatchesOf({ matches: [], isReplaceOpen: true }, HIDDEN)).toBeUndefined();
});

test('says whether every match is hidden and whether the current one is (#1233)', () => {
  expect(hiddenMatchesOf({ matches: [at(2), at(14)], current: at(14), isReplaceOpen: true }, HIDDEN)).toEqual({ count: 2, isAll: true, isCurrent: true, isReplaceOpen: true });
  expect(hiddenMatchesOf({ matches: [at(2), at(9)], current: at(9), isReplaceOpen: false }, HIDDEN)).toMatchObject({ isAll: false, isCurrent: false });
});
