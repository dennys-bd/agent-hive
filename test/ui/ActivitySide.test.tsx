import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ActivitySide } from '@/components/FilesPanel';
import { setLanguage } from '@/i18n';
import { localOf, taskOf } from './monitor-panel-harness';

vi.mock('@/hooks/use-tree-lease', () => ({ useTreeLease: () => undefined }));

// What the monitor asks of the activity sidebar beyond the activities view (#968): its header row's text, and details on a local activity
const TREE = { root: '/w/1', files: ['notes.txt'], marks: {}, folders: [], ignored: { files: [], folders: [] } };
beforeEach(() => {
  setLanguage('pt');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(TREE), { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => vi.unstubAllGlobals());

const more = (): HTMLElement => screen.getByRole('button', { name: 'mais ações' });

test('from is the header row\'s text, whole in its tooltip, beside the files\' ⋯; without it the row has no text (#968)', async () => {
  const { rerender } = render(<ActivitySide target={taskOf('I1')} tab="files" isShown from="do painel em foco · #1 Task 1" />);
  await screen.findByTitle('notes.txt');
  expect(screen.getByTitle('do painel em foco · #1 Task 1')).toHaveTextContent('do painel em foco · #1 Task 1');
  expect(more()).toBeInTheDocument();
  rerender(<ActivitySide target={taskOf('I1')} tab="files" isShown />);
  expect(more().parentElement?.textContent).toBe('');
});

test('a local activity shows the details it is given; with none, the stored details tab still shows arquivos (#968, #633)', async () => {
  const { rerender } = render(<ActivitySide target={localOf()} tab="details" isShown details={<p>resumo</p>} from="do painel em foco" />);
  expect(screen.getByText('resumo')).toBeInTheDocument();
  expect(screen.getByText('do painel em foco')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'mais ações' })).not.toBeInTheDocument();
  rerender(<ActivitySide target={localOf()} tab="details" isShown />);
  expect(await screen.findByTitle('notes.txt')).toBeInTheDocument();
  expect(more().parentElement?.textContent).toBe('');
});
