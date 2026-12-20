import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Flow } from '@/components/Flow';
import { setLanguage } from '@/i18n';
import { type Awaiting, awaitingState, runOf } from './approval-state';
import { firstFlow } from './flow-of.js';

// Its own file (#268): Radix's ContextMenu opens once per file under jsdom, so the menu opens once and each case arrives through rerender.
beforeEach(() => { setLanguage('pt'); vi.stubGlobal('fetch', vi.fn(async () => new Response('{"prs":[]}'))); });
afterEach(() => vi.unstubAllGlobals());

test('the menu says the same press: how far the merge is, criar issues…; feedback is off only while it merges (#1240)', async () => {
  const flow = (setup: Awaiting) => <Flow state={awaitingState(setup)} flow={firstFlow(awaitingState(setup))} />;
  const { rerender } = render(flow({}));
  fireEvent.contextMenu(screen.getByText('#1 Task 1').closest('li')!);
  await screen.findByRole('menuitem', { name: 'aprovar e mergear' });
  const items = (setup: Awaiting) => {
    rerender(flow(setup));
    return screen.getAllByRole('menuitem').slice(0, 2).map((item) => [item.textContent, item.getAttribute('aria-disabled')]);
  };
  const feedback = ['enviar feedback…', null];
  expect(items({})).toEqual([['aprovar e mergear', null], feedback]);
  expect(items({ onApprove: ['createTasks'], result: { decomposition: 'decomposition.md' } })).toEqual([['criar issues…', null], feedback]);
  rerender(flow({ wait: { conditions: ['approval', 'ci', 'merge'], passed: [] } }));
  expect(screen.queryByRole('menuitem', { name: /aprovar|feedback/ })).not.toBeInTheDocument(); // #1268: CI holds the wait
  expect(items({ merge: runOf('running', { state: 'checks' }) })).toEqual([['aguardando checks…', 'true'], feedback]);
  expect(items({ merge: runOf('running', { state: 'merging' }) })).toEqual([['mergeando 2 de 2…', 'true'], ['enviar feedback…', 'true']]);
});
