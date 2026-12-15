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

test.each(['open', 'result'] as const)("a card's bottom row wraps and keeps each item whole, the %s action at the right (#1206)", (action) => {
  render(<RunCard card={{ ...CARD, delivered: 3, total: 3, tokens: 41_300_000, ms: 3_600_000, action }} onAction={() => undefined} />);
  const row = screen.getByRole('button').parentElement as HTMLElement;
  expect(row).toHaveClass('flex-wrap', 'whitespace-nowrap', 'gap-x-4', 'gap-y-1');
  expect(row).not.toHaveClass('gap-4');
  expect(screen.getByRole('button')).toHaveClass('ml-auto');
});
