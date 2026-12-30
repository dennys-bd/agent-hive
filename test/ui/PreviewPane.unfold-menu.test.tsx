import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { PreviewPane } from '@/components/PreviewPane';
import { setLanguage } from '@/i18n';
import type { Activity } from '@/lib/activities';
import * as folds from '@/lib/preview-folds';
import type { Task } from '../../src/types';
import { jsonResponse } from '../fakes';
import { taskPairOf } from '../fixtures/work';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);

const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const activity: Activity = { kind: 'task', ...taskPairOf('I1', { worktree: '/w/hive-1' }), task, runs: [], sessions: [], status: 'working', worker: true };

test('the preview\'s context menu unfolds every section', async () => {
  setLanguage('pt');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => jsonResponse(url.includes('/file-version') ? { version: 'v1' } : { path: 'a.md', text: '# One\n\nfirst\n', version: 'v1' })));
  folds.foldAll(activity.activity.id, 'a.md', ['user-content-one']);
  render(<PreviewPane activity={activity} path="a.md" label="preview" active />);
  fireEvent.contextMenu(await screen.findByRole('heading', { name: 'One' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /^expandir todas as seções/ }));
  expect(screen.getByText('first')).toBeVisible();
  vi.unstubAllGlobals();
});
