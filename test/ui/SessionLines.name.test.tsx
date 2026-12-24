import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { LocalSessionLines, TaskSessionLine } from '@/components/SessionLines';
import { setLanguage } from '@/i18n';
import type { TaskActivity } from '@/lib/activities';
import type { LiveRun } from '../../src/task-runs';
import type { Session, Task } from '../../src/types';
import { taskPairOf } from '../fixtures/work';

// #1267: the left sidebar names a session by its specialized agent, live, asleep and starting
const S = '750fe5b0-0000-4000-8000-000000000001';
const designer: Session = { id: S, startedAt: '', stages: ['dev'], agent: 'claude', lastUsedAt: '', launch: { specializedAgent: 'hive:designer' } };
const task: Task = { item: { itemId: 'I1', id: '1', title: 'Task 1', body: '', url: '' }, stage: 'dev', boardColumn: 'Ready', auto: true };
const records = [{ id: 'a-I1', taskIds: ['I1'], sessions: [designer] }];
const activity: TaskActivity = { kind: 'task', ...taskPairOf('I1', {}, records[0]), task, runs: [], sessions: [], status: 'empty', worker: false, records };
const line = () => screen.getByRole('button');
beforeEach(() => setLanguage('pt'));

test('a live line reads its run\'s type and id with the identity in the tooltip, its status word the one that shrinks (#1267)', () => {
  const run: LiveRun = { ptyId: 'W1', label: 'designer · 750fe5b0', kind: 'session', agent: 'claude', session: '750fe5b0', identity: { agent: 'claude', specializedAgent: 'hive:designer', id: S } };
  render(<TaskSessionLine activity={activity} entry={{ run, session: designer, status: 'working' }} onOpenRun={vi.fn()} />);
  expect(line()).toHaveTextContent(/^designer 750fe5b0trabalhando$/);
  expect(screen.getByTitle('claude · hive:designer · 750fe5b0')).toBeInTheDocument();
  expect(screen.getByText('trabalhando')).toHaveClass('min-w-[46px]');
  expect(screen.getByTitle('claude · hive:designer · 750fe5b0')).toHaveClass('flex-1', 'min-w-0'); // the name takes only what the status leaves (#1310)
});

test('a sleeping line of a task and a stopped local one read the kept session\'s type (#1267)', () => {
  const { unmount } = render(<TaskSessionLine activity={activity} entry={{ session: designer, status: 'empty' }} onOpenRun={vi.fn()} />);
  expect(line()).toHaveTextContent(/^designer 750fe5b0dormindo$/);
  unmount();
  render(<LocalSessionLines workspace="hive" sessions={[{ ...designer, name: 'landing' }]} workers={[]} runs={[]} onOpenRun={vi.fn()} />);
  expect(line()).toHaveTextContent(/^designer landingdormindo$/);
  expect(screen.getByTitle('claude · hive:designer · 750fe5b0 · landing')).toBeInTheDocument();
});

test('a starting line has its type before its id, iniciando in the id\'s place (#1267)', () => {
  const run: LiveRun = { ptyId: 'P1', label: 'tdd', kind: 'stage', agent: 'codex', identity: { agent: 'codex', specializedAgent: 'hive:tdd' } };
  render(<LocalSessionLines workspace="hive" sessions={[]} workers={[]} runs={[{ run, status: 'working' }]} onOpenRun={vi.fn()} />);
  expect(line()).toHaveTextContent(/^tdd iniciandotrabalhando$/);
  expect(screen.getByTitle('codex · hive:tdd')).toBeInTheDocument();
});
