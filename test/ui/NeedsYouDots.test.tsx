import { render } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { NeedsYouDots } from '@/components/tasks/NeedsYouDots';
import { setLanguage } from '@/i18n';

beforeEach(() => setLanguage('en'));
const dotsOf = (container: HTMLElement): HTMLSpanElement[] => [...container.querySelectorAll('span')];

test('one ● N per status awaiting you, waiting, approval, review, each in its status colour with its tooltip and the caller\'s class (#1128)', () => {
  const { container } = render(<div><NeedsYouDots counts={{ waiting: 2, approval: 3, review: 1 }} className="text-xs" /></div>);
  const dots = dotsOf(container);
  expect(dots.map((d) => [d.textContent, d.title])).toEqual([['● 2', '2 awaiting you'], ['● 3', '3 awaiting approval'], ['● 1', '1 in review, awaiting approval']]);
  expect(dots[0]).toHaveClass('text-waiting', 'tabular-nums', 'text-xs');
  expect(dots[1]).toHaveClass('text-approval', 'tabular-nums', 'text-xs');
  expect(dots[2]).toHaveClass('text-review', 'tabular-nums', 'text-xs');
});

test('a status at 0 has no dot; all at 0 render nothing (#1128)', () => {
  const { container, rerender } = render(<div><NeedsYouDots counts={{ waiting: 0, approval: 0, review: 4 }} /></div>);
  expect(dotsOf(container).map((d) => d.textContent)).toEqual(['● 4']);
  rerender(<div><NeedsYouDots counts={{ waiting: 0, approval: 0, review: 0 }} /></div>);
  expect(container.firstElementChild).toBeEmptyDOMElement();
});
