import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PrRef } from '@/components/PrPage';
import { setLanguage } from '@/i18n';
import { slot } from './detail-slot-harness';
import { fakePrHive, type FakePrHive, prData, renderPage, STATE } from './pr-harness';

// #1062: acme/platform/app!7 on gitlab.com, as #1056's reads answer it: no checks, the project's one merge method
const MR = 'https://gitlab.com/acme/platform/app/-/merge_requests/7';
const MR_ROUTE = '/repositories/gitlab.com/acme%2Fplatform%2Fapp/pulls/7';
const MR_REF: PrRef = { host: 'gitlab.com', repository: 'acme/platform/app', number: 7 };

let hive: FakePrHive;
beforeEach(() => {
  setLanguage('pt');
  localStorage.clear();
  hive = fakePrHive();
  hive.pr = prData({ url: MR, methods: ['squash'] });
});
afterEach(() => vi.unstubAllGlobals());

test('an MR\'s 404 reads This PR was not found on GitLab. (#1062)', async () => {
  setLanguage('en');
  hive.answers[`GET ${MR_ROUTE}`] = { status: 404, body: { error: 'PR not found' } };
  renderPage(STATE, { pr: MR_REF });
  expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('This PR was not found on GitLab.');
});

test('on one\'s own MR approve and request changes are off, with GitLab\'s reason as their tooltip (#1062)', async () => {
  const user = userEvent.setup();
  hive.pr = prData({ url: MR, methods: ['squash'], author: 'ana' }); // the viewer
  renderPage(STATE, { pr: MR_REF });
  await user.click(await screen.findByRole('button', { name: /^revisar/ }));
  for (const name of [/^aprovar/, /^pedir mudanças/]) {
    expect(screen.getByRole('radio', { name }).closest('label')).toHaveAttribute('title', 'o GitLab não deixa aprovar o próprio PR');
  }
});

test('an MR no task holds: the PR without activity\'s note and create task\'s confirmation say GitLab (#1062)', async () => {
  const user = userEvent.setup();
  renderPage(STATE, { pr: MR_REF }, { slotted: true });
  expect(await slot().findByText('criar tarefa liga este PR a uma tarefa nova na source hive, sem sync com o GitLab.')).toBeInTheDocument();
  await user.click(slot().getByRole('button', { name: 'criar tarefa…' }));
  expect(screen.getByText('#7 fica ligado a uma tarefa nova na source hive, sem sync: mudanças no GitLab não chegam à tarefa.')).toBeInTheDocument();
});

test('a 409 on an MR\'s title edit says the PR changed on GitLab (#1062)', async () => {
  const user = userEvent.setup();
  hive.answers[`POST ${MR_ROUTE}`] = { status: 409, body: { error: 'the PR changed since the page read it' } };
  renderPage(STATE, { pr: MR_REF });
  await screen.findByRole('heading', { name: 'The PR' });
  await user.click(screen.getAllByRole('button', { name: 'editar' })[0]);
  await user.type(screen.getByRole('textbox', { name: 'título' }), ' again');
  await user.click(screen.getByRole('button', { name: 'salvar' }));
  expect(await screen.findByText('o PR mudou no GitLab; recarregado, seu texto foi mantido')).toBeInTheDocument();
});
