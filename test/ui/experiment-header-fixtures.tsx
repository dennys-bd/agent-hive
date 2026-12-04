import type userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/react';
import { useBenchmark } from '@/components/benchmark/benchmark-dock';
import { ExperimentHeader } from '@/components/benchmark/ExperimentHeader';
import type { Experiment } from '../../src/types';
import { DONE, EXPERIMENTS } from './benchmark-fixtures';

export function Head({ experiment }: { experiment: Experiment }) {
  const benchmark = useBenchmark(EXPERIMENTS);
  return <ExperimentHeader benchmark={benchmark} experiment={experiment} />;
}
export const more = (user: ReturnType<typeof userEvent.setup>): Promise<void> => user.click(screen.getByRole('button', { name: 'mais ações' }));
export const LEFT = [{ token: 'aaaa1', activities: 2 }, { token: 'bbbb1', activities: 1 }];
export const CLEAN = `/benchmark/experiments/${DONE.id}/clean`;
export const PATCH = `/benchmark/experiments/${DONE.id}`;
