import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ReviewContext, type ReviewPane, sessionName } from '@/components/review-context';
import { AgentIcon, SessionChip, SessionLabel, SessionName } from '@/components/SessionLabel';
import { StatusWord } from '@/components/StatusWord';
import { setLanguage } from '@/i18n';
import { EMPTY_REVIEW } from '@/lib/review-view';
import { taskReview } from '@/lib/review-events';
import type { AgentId } from '../../src/types';

// #1267: a session is its agent's mark, its specialized agent's short name, then its title or id
const ID = '750fe5b0-0000-4000-8000-000000000001';
const OTHER = '7be21c04-0000-4000-8000-000000000002';
const DESIGNER = { agent: 'claude' as const, specializedAgent: 'hive:designer', id: ID };
const PANE: ReviewPane = {
  reviewKey: taskReview('I1'), scope: 'worktree', task: '#1 Task 1', review: EMPTY_REVIEW, defaultSession: ID, refresh: vi.fn(), edit: vi.fn(), isSending: false, track: (request) => request,
  sessions: [{ ...DESIGNER, status: 'working', lastUsedAt: 'T' }, { id: OTHER, agent: 'codex', name: 'fix login', status: 'empty', lastUsedAt: 'T' }],
};
beforeEach(() => setLanguage('pt'));

test('only a tight name lets its id ask for no room, so a menu sized by its content still shows it (#1267)', () => {
  const { rerender } = render(<SessionName who={DESIGNER} isTight />);
  expect(screen.getByText('750fe5b0')).toHaveClass('w-0');
  rerender(<SessionName who={DESIGNER} />);
  expect(screen.getByText('750fe5b0')).not.toHaveClass('w-0');
});

test('the id asks for no more room than its text has, or a box sized by its content would hide it (#1267)', () => {
  const { rerender } = render(<SessionName who={DESIGNER} />);
  expect(screen.getByText('750fe5b0').style.flexBasis).toBe('8ch'); // jsdom lays nothing out: the wrap itself is checked in a browser
  rerender(<SessionName who={{ ...DESIGNER, name: 'redraw the whole sidebar' }} />);
  expect(screen.getByText('redraw the whole sidebar').style.flexBasis).toBe('9ch');
});

test('the mark, the short name and the id, the whole identity in the tooltip; a title takes the id\'s place (#1267)', () => {
  const { container, rerender } = render(<SessionName who={DESIGNER} />);
  expect(container).toHaveTextContent(/^designer 750fe5b0$/);
  expect(container.querySelector('svg[data-icon="claude"]')).not.toBeNull();
  expect(screen.getByTitle('claude · hive:designer · 750fe5b0')).toBeInTheDocument();
  expect(screen.getByText('750fe5b0')).toHaveClass('font-mono');
  rerender(<SessionName who={{ ...DESIGNER, name: 'fix login' }} />);
  expect(container).toHaveTextContent(/^designer fix login$/);
  expect(screen.getByTitle('claude · hive:designer · 750fe5b0 · fix login')).toBeInTheDocument();
});

test('before the id is known the tail takes its place, and with none the name stands alone (#1267)', () => {
  const { container, rerender } = render(<SessionName who={{ agent: 'codex' }} tail="iniciando" />);
  expect(container).toHaveTextContent(/^codex iniciando$/);
  expect(screen.getByText('iniciando')).not.toHaveClass('font-mono');
  rerender(<SessionName who={{ agent: 'codex' }} />);
  expect(container.textContent).toBe('codex');
});

test('in a picker the name is in the foreground and the rest muted; elsewhere both keep the place\'s colour (#1267)', () => {
  const { rerender } = render(<SessionName who={DESIGNER} isPicker />);
  expect(screen.getByText('designer')).toHaveClass('text-foreground');
  expect(screen.getByText('750fe5b0')).toHaveClass('text-muted-foreground');
  rerender(<SessionName who={DESIGNER} />);
  expect(screen.getByText('designer')).not.toHaveClass('text-foreground');
  expect(screen.getByText('750fe5b0')).not.toHaveClass('text-muted-foreground');
});

test.each<[AgentId, string]>([['claude', 'text-agent-claude'], ['codex', 'text-agent-codex'], ['copilot', 'text-agent-copilot']])('%s\'s mark has its own colour (#1267)', (agent, colour) => {
  const { container } = render(<AgentIcon agent={agent} />);
  expect(container.querySelector('svg')).toHaveClass(colour);
});

test('inside a review pane a label and a chip find the session by its id; the chip\'s text stays and its tooltip says the type (#1267)', () => {
  const { container } = render(<ReviewContext.Provider value={PANE}><SessionLabel id={ID} /><SessionChip id={ID} text={'@\u2003·750f'} /></ReviewContext.Provider>);
  expect(screen.getByText('designer')).toBeInTheDocument();
  const chip = container.querySelector('[data-slot="mention-chip"]');
  expect(chip?.textContent).toBe('@\u2003·750f');
  expect(chip).toHaveAttribute('title', 'claude · hive:designer · 750fe5b0');
});

test('sessionName says the agent and the type in words; a session the list does not hold is its short id alone (#1267)', () => {
  expect(sessionName(ID, PANE.sessions)).toBe('claude designer 750fe5b0');
  expect(sessionName(OTHER, PANE.sessions)).toBe('codex fix login');
  expect(sessionName('0badc0de-0000', PANE.sessions)).toBe('0badc0de');
  expect(sessionName('new', PANE.sessions)).toBe('nova sessão');
});

test('a status word that can shrink keeps 46px, its dot and first letters (#1267)', () => {
  const { container, rerender } = render(<StatusWord status="working" canShrink />);
  expect(container.firstElementChild).toHaveClass('min-w-[46px]', 'truncate', 'text-working');
  expect(container).toHaveTextContent('trabalhando');
  rerender(<StatusWord status="working" />);
  expect(container.firstElementChild).toHaveClass('shrink-0');
});
