import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { runRefusalToast } from '@/components/run-refusal-toast';
import { Toaster } from '@/components/ui/sonner';
import { setLanguage } from '@/i18n';
import { refusedIn } from '@/lib/removal-refusal';
import { toast } from '@/lib/toast';

// #1392: a delete git refused answers a code; the toast words it, and never shows the server's English sentence
const SERVER = 'the worktree has uncommitted changes';
const refused = (body: unknown): Error => Object.assign(new Error(SERVER), { status: 409, body });
beforeEach(() => { setLanguage('en'); });
afterEach(() => { act(() => { toast.dismiss(); }); }); // sonner keeps its toasts outside React

test.each([
  ['pt', { reason: 'dirty', path: 'hive-1', files: ' M a.txt' }, /hive-1 tem mudanças não commitadas:/],
  ['en', { reason: 'dirty', path: 'hive-2', files: ' M a.txt' }, /hive-2 has changes that are not committed:/],
  ['pt', { reason: 'unmerged', branch: 'hive/3', target: 'main' }, /o branch hive\/3 não está mergeado em main/],
  ['en', { reason: 'unexpected' }, /^Unexpected error$/],
] as const)('a refused delete toasts its code in %s', async (language, body, words) => {
  setLanguage(language);
  render(<Toaster />);
  act(() => runRefusalToast(refused({ error: SERVER, refused: body })));
  expect(await screen.findByText(words)).toBeInTheDocument();
  expect(screen.queryByText(SERVER)).not.toBeInTheDocument();
});

test('an answer with no known refusal keeps its own words', async () => {
  for (const body of [undefined, null, 'x', {}, { refused: 'x' }, { refused: { reason: 'other' } }]) expect(refusedIn(body)).toBeUndefined();
  render(<Toaster />);
  act(() => runRefusalToast(refused({ error: SERVER })));
  expect(await screen.findByText(SERVER)).toBeInTheDocument();
});
