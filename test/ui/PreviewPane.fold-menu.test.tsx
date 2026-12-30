import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { PreviewPane } from '@/components/PreviewPane';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import type { Task } from '../../src/types';
import { jsonResponse } from '../fakes';
import { taskPairOf } from '../fixtures/work';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const activity: Activity = { kind: 'task', ...taskPairOf('I1', { worktree: '/w/hive-1' }), task, runs: [], sessions: [], status: 'working', worker: true };

test('the preview\'s context menu folds every section, its shortcut beside it, and leaves the focus where the fold keys work', async () => {
  setLanguage('en');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => jsonResponse(url.includes('/file-version') ? { version: 'v1' } : { path: 'a.md', text: '# One\n\nfirst [link](#one)\n', version: 'v1' })));
  render(<PreviewPane activity={activity} path="a.md" label="preview" active />);
  const link = await screen.findByRole('link', { name: 'link' });
  link.focus();
  fireEvent.contextMenu(link);
  const item = screen.getByRole('menuitem', { name: /^fold all sections/ });
  expect(item).toHaveTextContent('Ctrl+Alt+Shift+[');
  fireEvent.click(item);
  expect(link).not.toBeVisible();
  await waitFor(() => expect(document.activeElement).toHaveAttribute('tabindex', '0'));
  vi.unstubAllGlobals();
});
