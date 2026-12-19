import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { FindNote } from '@/components/plugins/FindNote';
import { setLanguage } from '@/i18n';
import type { HiddenMatches } from '@/lib/hidden-matches';
import type { Language } from '../../src/types';

const some = (count: number, extra: Partial<HiddenMatches> = {}): HiddenMatches => ({ count, isAll: false, isCurrent: false, isReplaceOpen: false, ...extra });
function said(language: Language, matches: HiddenMatches | undefined, props: { isPreview?: boolean; isReadOnly?: boolean } = {}): string | null {
  setLanguage(language);
  const { unmount } = render(<FindNote matches={matches} isPreview={props.isPreview ?? false} isReadOnly={props.isReadOnly ?? false} />);
  const text = screen.getByRole('status').textContent;
  unmount();
  return text;
}

test('each sentence in both languages: a base, the current match, at most one ending; a read-only text has no replace ending (#1233)', () => {
  const cases: [HiddenMatches, { isPreview?: boolean; isReadOnly?: boolean }, string, string][] = [
    [some(1), {}, '1 match in a hidden line', '1 resultado em uma linha escondida'],
    [some(3), {}, '3 matches in hidden lines', '3 resultados em linhas escondidas'],
    [some(1, { isAll: true, isCurrent: true }), {}, 'the only match is in a hidden line', 'o único resultado está em uma linha escondida'],
    [some(2, { isAll: true, isCurrent: true }), {}, 'all 2 matches are in hidden lines', 'os 2 resultados estão em linhas escondidas'],
    [some(1, { isCurrent: true }), {}, '1 match in a hidden line, the current one', '1 resultado em uma linha escondida, o atual'],
    [some(3, { isCurrent: true }), {}, '3 matches in hidden lines, including the current one', '3 resultados em linhas escondidas, incluindo o atual'],
    [some(1, { isReplaceOpen: true }), {}, '1 match in a hidden line · replace all changes it', '1 resultado em uma linha escondida · substituir tudo a altera'],
    [some(3, { isReplaceOpen: true }), {}, '3 matches in hidden lines · replace all changes them', '3 resultados em linhas escondidas · substituir tudo as altera'],
    [some(3, { isReplaceOpen: true }), { isReadOnly: true }, '3 matches in hidden lines', '3 resultados em linhas escondidas'],
    [some(3, { isReplaceOpen: true }), { isPreview: true, isReadOnly: true }, '3 matches in hidden lines · the preview leaves condition lines out', '3 resultados em linhas escondidas · o preview não mostra as linhas de condição'],
  ];
  for (const [matches, props, en, pt] of cases) expect([said('en', matches, props), said('pt', matches, props)]).toEqual([en, pt]);
});

test('the status stays mounted and empty with nothing to say; the action sits outside it and shows only when given; the current match hidden raises the text (#1233)', () => {
  setLanguage('pt');
  const onShowText = vi.fn();
  const note = (matches?: HiddenMatches, action?: () => void) => <FindNote matches={matches} isPreview={false} isReadOnly={false} onShowText={action} />;
  const { rerender } = render(note(undefined, onShowText));
  const status = screen.getByRole('status');
  expect([status.textContent, screen.queryByRole('button'), status.closest('.border-b')]).toEqual(['', null, null]);
  rerender(note(some(2), onShowText));
  expect(screen.getByRole('status')).toBe(status);
  const action = screen.getByRole('button', { name: 'ver no modo texto' });
  expect([status.contains(action), action.getAttribute('aria-keyshortcuts')]).toEqual([false, 'Control+Alt+Shift+T']);
  fireEvent.click(action);
  expect(onShowText).toHaveBeenCalledTimes(1);
  expect(status.closest('.border-b')).toHaveClass('text-muted-foreground');
  rerender(note(some(2, { isCurrent: true })));
  expect(status.closest('.border-b')).toHaveClass('text-foreground');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
