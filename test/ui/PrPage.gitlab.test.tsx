import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PrRef } from '@/components/PrPage';
import { setLanguage } from '@/i18n';
import { slot } from './detail-slot-harness';
import { fakePrHive, type FakePrHive, prData, renderPage, STATE } from './pr-harness';

// #1062: acme/platform/app!7 on gitlab.com, as #1056's reads answer it: no checks unless a test gives them (#790), the project's one merge method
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

test('an MR\'s page renders from #1056\'s PrData: description, timeline, properties and files; no checks block and no re-run while its pipeline has no job (#1062)', async () => {
  const user = userEvent.setup();
  renderPage(STATE, { pr: MR_REF }, { slotted: true });
  expect(await screen.findByRole('heading', { name: 'The PR' })).toBeInTheDocument();
  expect(hive.calls.some((c) => c.method === 'GET' && c.url === MR_ROUTE)).toBe(true);
  expect(screen.getByRole('region', { name: 'descrição' })).toHaveTextContent('The description');
  expect(screen.getByRole('region', { name: 'conversa' })).toBeInTheDocument();
  expect(slot().getByRole('region', { name: 'este PR' })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'checks' })).toBeNull();
  expect(screen.queryByRole('button', { name: 're-executar falhas' })).toBeNull();
  await user.click(await screen.findByRole('tab', { name: 'arquivos 1' }));
  expect(await screen.findByRole('region', { name: 'src/a.ts' })).toBeInTheDocument();
});

test('an MR\'s failed job links to its page on GitLab, and re-run failures posts to the MR\'s route (#790)', async () => {
  const user = userEvent.setup();
  const url = 'https://gitlab.com/acme/platform/app/-/jobs/1';
  hive.pr = prData({ url: MR, methods: ['squash'], checks: { state: 'failure', items: [{ name: 'build', state: 'failure', url }] } });
  renderPage(STATE, { pr: MR_REF });
  const box = within(await screen.findByRole('region', { name: 'checks' }));
  expect(box.getByRole('link', { name: 'build' })).toHaveAttribute('href', url);
  await user.click(box.getByRole('button', { name: 're-executar falhas' }));
  await waitFor(() => expect(hive.calls.some((c) => c.method === 'POST' && c.url === `${MR_ROUTE}/checks/rerun`)).toBe(true));
});

// Its own test file's one menu: Radix's menus open reliably once per file under jsdom
test('the merge picker offers only the project\'s squash (#1062)', async () => {
  const user = userEvent.setup();
  renderPage(STATE, { pr: MR_REF });
  await screen.findByRole('heading', { name: 'The PR' });
  const box = within(screen.getByRole('region', { name: 'mergear' }));
  expect(box.getByRole('button', { name: 'squash e merge' })).toBeInTheDocument();
  box.getByRole('button', { name: 'método de merge' }).focus();
  await user.keyboard('{Enter}');
  expect((await screen.findAllByRole('menuitemradio')).map((item) => item.textContent)).toEqual(['squash']);
});

test('the header opens the MR on its host, with /diffs while the files tab is open (#1062)', async () => {
  const user = userEvent.setup();
  renderPage(STATE, { pr: MR_REF, header: (_reload, external) => <p>{`external ${external}`}</p> });
  expect(screen.getByText(`external ${MR}`)).toBeInTheDocument(); // before the read: buildPrLink(ref)
  await screen.findByRole('heading', { name: 'The PR' });
  await user.click(await screen.findByRole('tab', { name: 'arquivos 1' }));
  expect(screen.getByText(`external ${MR}/diffs`)).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: /^conversa/ }));
  expect(screen.getByText(`external ${MR}`)).toBeInTheDocument();
});
