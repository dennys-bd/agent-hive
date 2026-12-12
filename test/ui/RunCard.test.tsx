import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import type { RunCardRow } from '@/components/benchmark/execution/execution-rows';
import { RunCard } from '@/components/benchmark/execution/RunCard';
import { setLanguage } from '@/i18n';
import { ruleLabel } from '@/lib/rule-effects';
import type { UsageRule } from '../../src/types';

beforeEach(() => setLanguage('en'));
const RULE: UsageRule = { source: 'week', percent: 90, maxWorkers: 0 };
const CARD: RunCardRow = { key: 'tok1', letter: 'A', token: 'tok1', shortToken: 'tok1', status: 'running', segments: ['open'], delivered: 0, total: 1, action: 'open' };

test('a live card held by a usage rule names the rule in the waiting colour; without one it shows no such line (#1151)', () => {
  const { rerender } = render(<RunCard card={{ ...CARD, heldBy: RULE }} onAction={() => undefined} />);
  expect(screen.getByText(`held by a usage rule: ${ruleLabel(RULE)}`)).toHaveClass('text-waiting');
  rerender(<RunCard card={CARD} onAction={() => undefined} />);
  expect(screen.queryByText(/held by a usage rule/)).toBeNull();
});
