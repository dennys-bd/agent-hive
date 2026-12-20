import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { MentionField } from '@/components/MentionField';
import { ReviewContext, type ReviewPane } from '@/components/review-context';
import { SessionPicker } from '@/components/SessionPicker';
import { SessionChip, SessionLabel } from '@/components/SessionLabel';
import { setLanguage } from '@/i18n';
import { EMPTY_REVIEW } from '@/lib/review-view';
import { taskReview } from '@/lib/review-events';
import { NEW_DESIGN_SESSION } from '../../src/types';

vi.mock('@/lib/caret', () => ({ caretRect: vi.fn(() => ({ left: 140, top: 220, height: 20 })) })); // jsdom lays nothing out

// #1267: a session is picked knowing what it is
const DESIGNER = '750fe5b0-0000-4000-8000-000000000001';
const TITLED = '7be21c04-0000-4000-8000-000000000002';
const PANE: ReviewPane = {
  reviewKey: taskReview('I1'), scope: 'worktree', task: '#1 Task 1', review: EMPTY_REVIEW, defaultSession: DESIGNER, refresh: vi.fn(), edit: vi.fn(), isSending: false, track: (request) => request,
  sessions: [{ id: DESIGNER, agent: 'claude', specializedAgent: 'hive:designer', status: 'working', lastUsedAt: 'T' }, { id: TITLED, agent: 'codex', name: 'fix login', status: 'empty', lastUsedAt: 'T' }],
};
beforeEach(() => setLanguage('pt'));

test('the session picker shows the specialized agent closed and in its rows, in the foreground (#1267)', async () => {
  const user = userEvent.setup();
  render(<ReviewContext.Provider value={PANE}><SessionPicker value={DESIGNER} onChange={vi.fn()} /></ReviewContext.Provider>);
  const closed = screen.getByRole('button', { name: 'sessão' });
  expect(closed).toHaveTextContent(/^designer 750fe5b0$/);
  expect(screen.getByText('designer')).toHaveClass('text-foreground');
  closed.focus();
  await user.keyboard('{Enter}');
  expect((await screen.findAllByRole('menuitem')).map((row) => row.textContent)).toEqual(['designer 750fe5b0', 'codex fix login', 'nova sessão ›']);
});

function Field() {
  const [value, setValue] = useState('');
  return <ReviewContext.Provider value={PANE}><MentionField label="comentário" value={value} chips={[]} onChange={setValue} /></ReviewContext.Provider>;
}

test.each([['@designer', 'designer 750fe5b0'], ['@claude', 'designer 750fe5b0'], ['@750fe', 'designer 750fe5b0'], ['@fix', 'codex fix login'], ['@7be21', 'codex fix login']])('%s finds its session (#1267)', async (typed, name) => {
  const user = userEvent.setup();
  render(<Field />);
  await user.type(screen.getByRole('textbox', { name: 'comentário' }), typed);
  const rows = screen.getAllByRole('option').map((row) => row.textContent ?? '');
  expect(rows).toHaveLength(2); // the session, then nova sessão
  expect(rows[0]).toContain(name);
});

test('a new designer session is named by its agent, and its chip holds no identity (#1266)', () => {
  render(<ReviewContext.Provider value={PANE}><p><SessionLabel id={NEW_DESIGN_SESSION} /></p><SessionChip id={NEW_DESIGN_SESSION} text={'@\u2003·nova'} /></ReviewContext.Provider>);
  expect(screen.getByText('nova sessão designer')).toBeInTheDocument();
  expect(document.querySelector('[data-slot="mention-chip"]')).not.toHaveAttribute('title');
});
