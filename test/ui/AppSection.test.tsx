import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { AppSection, searchEntries } from '@/components/settings/AppSection';
import { setLanguage, t } from '@/i18n';
import { draftFrom } from '@/lib/settings-form';
import { searchSettings, settingAnchor } from '@/lib/settings-search';

beforeEach(() => setLanguage('pt'));

test('the trusted domains card lists chips; × removes one, Enter adds a host, a bad one stays with the error (#513)', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<AppSection draft={{ ...draftFrom(undefined), trustedDomains: ['github.com'] }} onChange={onChange} />);

  expect(screen.getByRole('heading', { level: 2, name: t('settings.trustedDomains') })).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: t('settings.trustedDomains.remove', { host: 'github.com' }) }));
  expect(onChange).toHaveBeenLastCalledWith({ trustedDomains: [] });

  const input = screen.getByRole('textbox', { name: t('settings.trustedDomains.add') });
  await user.type(input, 'Docs.Example.com{Enter}');
  expect(onChange).toHaveBeenLastCalledWith({ trustedDomains: ['github.com', 'docs.example.com'] });
  expect(input).toHaveValue('');

  await user.type(input, 'https://x.com{Enter}');
  expect(onChange).toHaveBeenLastCalledWith({ trustedDomains: ['github.com', 'docs.example.com'] });
  expect(input).toHaveValue('https://x.com');
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByText(t('settings.error.trustedDomain', { host: 'https://x.com' }))).toBeInTheDocument();
});

test('the terminal card: font and lines side by side', () => {
  render(<AppSection draft={draftFrom(undefined)} onChange={vi.fn()} />);
  expect(screen.getByRole('heading', { level: 2, name: 'terminal' })).toBeInTheDocument();
  for (const [key, pt] of [['settings.terminalFont', 'fonte'], ['settings.consoleLines', 'linhas por canal']] as const) expect(screen.getByLabelText(pt)).toBe(screen.getByLabelText(t(key)));
  expect(screen.getByText(t('settings.consoleLines.hint'))).toHaveTextContent('no console · 100 a 100.000; as mais antigas saem primeiro');
});

test('a card header drops its hint under the title when the card is narrow, and puts it beside from @2xl; the title never wraps', () => {
  render(<AppSection draft={draftFrom(undefined)} onChange={vi.fn()} />);
  const title = screen.getByRole('heading', { level: 2, name: t('settings.trustedDomains') });
  expect(title).toHaveClass('whitespace-nowrap');
  // the header is the query container, never the section: containment there would undo the section's subgrid (#614)
  expect(title.parentElement?.parentElement).toHaveClass('@container');
  expect(title.closest('section')).not.toHaveClass('@container');
  expect(title.parentElement).toHaveClass('flex-col', '@2xl:flex-row', '@2xl:items-baseline');
  expect(title.parentElement).toContainElement(screen.getByText(t('settings.trustedDomains.hint')));
});

test('side-by-side cards share their grid rows: each card is a two-row subgrid (header, body) with no gap between them', () => {
  render(<AppSection draft={draftFrom(undefined)} onChange={vi.fn()} />);
  for (const key of ['settings.group.appearance', 'settings.group.window', 'settings.group.terminal', 'settings.trustedDomains', 'settings.sidebarsPerView'] as const) {
    const card = screen.getByRole('heading', { level: 2, name: t(key) }).closest('section');
    expect(card).toHaveClass('grid', 'grid-rows-subgrid', 'row-span-2', 'gap-y-0');
    expect(card?.parentElement).toHaveClass('grid', 'grid-cols-2', 'gap-4');
  }
});

test('the window card: the close select, then the notifications group, a switch per kind, all on in a new form, each toggling its own; no other switch is there (#199, #614)', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const draft = draftFrom(undefined);
  const { rerender } = render(<AppSection draft={draft} onChange={onChange} />);
  const card = screen.getByRole('region', { name: t('settings.group.window') });
  expect(within(card).getByRole('combobox', { name: t('settings.onClose') })).toBeInTheDocument();
  const group = within(card).getByRole('group', { name: t('settings.notifications') });
  expect(within(group).getByText(t('settings.notifications.hint'))).toBeInTheDocument();
  // #614: the close-tab switches live in execution; #1165: the update check is the card's one switch outside the group
  expect(within(card).getAllByRole('switch').filter((s) => !group.contains(s)).map((s) => s.id)).toEqual(['settings-check-updates']);
  expect(within(group).getAllByRole('switch').map((s) => s.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true', 'true']);
  await user.click(within(group).getByRole('switch', { name: t('settings.notifications.pr') }));
  expect(onChange).toHaveBeenLastCalledWith({ notifications: { waiting: true, approval: true, pr: false, failed: true } });
  rerender(<AppSection draft={{ ...draft, notifications: { waiting: false, approval: true, pr: true, failed: true } }} onChange={onChange} />);
  expect(within(group).getByRole('switch', { name: t('settings.notifications.waiting') })).toHaveAttribute('aria-checked', 'false');
  await user.click(within(group).getByRole('switch', { name: t('settings.notifications.failed') }));
  expect(onChange).toHaveBeenLastCalledWith({ notifications: { waiting: false, approval: true, pr: true, failed: false } });
});

test('the window card holds the check for updates switch with its hint, on in a new form, saving checkUpdates (#1165)', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const { rerender } = render(<AppSection draft={draftFrom(undefined)} onChange={onChange} />);
  const card = screen.getByRole('region', { name: t('settings.group.window') });
  const toggle = within(card).getByRole('switch', { name: t('settings.checkUpdates') });
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(within(card).getByText(t('settings.checkUpdates.hint'))).toBeInTheDocument();
  await user.click(toggle);
  expect(onChange).toHaveBeenLastCalledWith({ checkUpdates: false });
  rerender(<AppSection draft={{ ...draftFrom(undefined), checkUpdates: false }} onChange={onChange} />);
  expect(within(card).getByRole('switch', { name: t('settings.checkUpdates') })).toHaveAttribute('aria-checked', 'false');
});

test('the Settings search lands on the window card for "check for updates" and "when the window closes" (#1165)', () => {
  render(<AppSection draft={draftFrom(undefined)} onChange={vi.fn()} />);
  const entries = searchEntries();
  for (const key of ['settings.checkUpdates', 'settings.onClose'] as const) {
    const entry = entries.find((e) => e.anchor === settingAnchor(key));
    expect(entry?.path).toEqual(['settings.section.app', 'settings.group.window']);
    expect(document.getElementById(settingAnchor(key))).not.toBeNull();
  }
  expect(document.getElementById(settingAnchor('settings.checkUpdates'))).toContainElement(screen.getByRole('switch', { name: t('settings.checkUpdates') }));
});

test('the appearance card sets the files tree icons: the set, where they show and muted; with none the other two are disabled (#754)', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const draft = draftFrom(undefined);
  const { rerender } = render(<AppSection draft={draft} onChange={onChange} />);
  const card = screen.getByRole('region', { name: t('settings.group.appearance') });

  within(card).getByRole('combobox', { name: t('settings.fileIcons') }).focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: 'vscode-icons' }));
  expect(onChange).toHaveBeenLastCalledWith({ fileIcons: { set: 'vscode', scope: 'all', muted: true } });

  within(card).getByRole('combobox', { name: t('settings.fileIcons.scope') }).focus();
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('option', { name: t('settings.fileIcons.scope.folders') }));
  expect(onChange).toHaveBeenLastCalledWith({ fileIcons: { set: 'material', scope: 'folders', muted: true } });

  await user.click(within(card).getByRole('switch', { name: t('settings.fileIcons.muted') })); // on by default: the click turns it off
  expect(onChange).toHaveBeenLastCalledWith({ fileIcons: { set: 'material', scope: 'all', muted: false } });
  expect(within(card).getByText(t('settings.fileIcons.muted.hint'))).toBeInTheDocument();

  rerender(<AppSection draft={{ ...draft, fileIcons: { set: 'none', scope: 'all', muted: false } }} onChange={onChange} />);
  expect(within(card).getByRole('combobox', { name: t('settings.fileIcons') })).toBeEnabled();
  expect(within(card).getByRole('combobox', { name: t('settings.fileIcons.scope') })).toBeDisabled();
  expect(within(card).getByRole('switch', { name: t('settings.fileIcons.muted') })).toBeDisabled();
});

test('the sidebars per view card: left and right off with the right tab on in a new form; the tab is disabled while right is off and keeps its value (#821)', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const draft = draftFrom(undefined);
  const { rerender } = render(<AppSection draft={draft} onChange={onChange} />);
  const card = screen.getByRole('region', { name: t('settings.sidebarsPerView') });
  expect(within(card).getByText(t('settings.sidebarsPerView.hint'))).toBeInTheDocument(); // in the card's header (#513)
  expect(within(card).getAllByRole('switch').map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
  expect(within(card).getByRole('switch', { name: t('settings.sidebarsPerView.rightTab') })).toBeDisabled();
  await user.click(within(card).getByRole('switch', { name: t('settings.sidebarsPerView.left') }));
  expect(onChange).toHaveBeenLastCalledWith({ sidebarsPerView: { left: true, right: false, rightTab: true } });
  await user.click(within(card).getByRole('switch', { name: t('settings.sidebarsPerView.right') }));
  expect(onChange).toHaveBeenLastCalledWith({ sidebarsPerView: { left: false, right: true, rightTab: true } });
  rerender(<AppSection draft={{ ...draft, sidebarsPerView: { left: false, right: true, rightTab: true } }} onChange={onChange} />);
  expect(within(card).getByText(t('settings.sidebarsPerView.rightTab.hint'))).toBeInTheDocument();
  await user.click(within(card).getByRole('switch', { name: t('settings.sidebarsPerView.rightTab') }));
  expect(onChange).toHaveBeenLastCalledWith({ sidebarsPerView: { left: false, right: true, rightTab: false } });
  rerender(<AppSection draft={{ ...draft, sidebarsPerView: { left: false, right: false, rightTab: true } }} onChange={onChange} />);
  const tab = within(card).getByRole('switch', { name: t('settings.sidebarsPerView.rightTab') });
  expect(tab).toBeDisabled();
  expect(tab).toHaveAttribute('aria-checked', 'true');
});

test('the log card is there with and without the tours card, after it, and a choice patches the draft\'s level', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const draft = draftFrom(undefined);
  const { rerender } = render(<AppSection draft={draft} onChange={onChange} />);
  expect(screen.getByRole('radio', { name: 'info' })).toHaveAttribute('aria-checked', 'true');
  await user.click(screen.getByRole('radio', { name: 'debug' }));
  expect(onChange).toHaveBeenLastCalledWith({ logLevel: 'debug' });

  const tours = { devTools: { info: undefined, known: undefined, refresh: async () => undefined }, onReplay: vi.fn() };
  rerender(<AppSection draft={{ ...draft, logLevel: 'warn' }} onChange={onChange} tours={tours} />);
  expect(screen.getByRole('radio', { name: 'warn' })).toHaveAttribute('aria-checked', 'true');
  const cards = screen.getAllByRole('region').map((card) => card.id);
  expect(cards.slice(-3)).toEqual([settingAnchor('settings.tours'), settingAnchor('settings.group.health'), settingAnchor('settings.group.log')]);
});

test('the Settings search lands on the log level by its name and by "debug"', () => {
  render(<AppSection draft={draftFrom(undefined)} onChange={vi.fn()} />);
  for (const query of ['nível do log', 'log level', 'debug']) {
    const [hit] = searchSettings(query, searchEntries(), 'pt');
    expect(hit?.entry.anchor, query).toBe(settingAnchor('settings.logLevel'));
  }
  expect(document.getElementById(settingAnchor('settings.logLevel'))).toContainElement(screen.getByRole('radio', { name: 'debug' }));
});

test('the health card sets the Linux pressure limit: 10 in a new form, its hint says where it counts, in both languages (#976)', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const copy = {
    pt: ['saúde', 'limite da pressão de memória no Linux (%)', '1 a 100 · quanto do último minuto ficou parado à espera de memória; a partir daqui a pressão é alta · só vale no Linux e em distros WSL 2'],
    en: ['health', 'Linux memory pressure limit (%)', '1 to 100 · how much of the last minute was stalled waiting for memory; from here on the pressure is high · only counts on Linux and in WSL 2 distros'],
  } as const;
  for (const language of ['pt', 'en'] as const) {
    setLanguage(language);
    const [title, label, hint] = copy[language];
    const { unmount } = render(<AppSection draft={draftFrom(undefined)} onChange={onChange} />);
    const card = screen.getByRole('region', { name: title });
    const input = within(card).getByRole('spinbutton', { name: label });
    expect(input).toHaveValue(10);
    expect(input).toHaveAccessibleDescription(hint);
    await user.clear(input);
    await user.type(input, '25');
    expect(onChange).toHaveBeenLastCalledWith({ linuxStallLimit: '25' });
    unmount();
  }
});

test('the Settings search lands on the Linux pressure limit by its name in both languages (#976)', () => {
  render(<AppSection draft={draftFrom(undefined)} onChange={vi.fn()} />);
  for (const query of ['pressão de memória', 'memory pressure']) {
    const [hit] = searchSettings(query, searchEntries(), 'pt');
    expect(hit?.entry.anchor, query).toBe(settingAnchor('settings.linuxStallLimit'));
  }
  expect(document.getElementById(settingAnchor('settings.linuxStallLimit'))).toContainElement(screen.getByRole('spinbutton', { name: t('settings.linuxStallLimit') }));
});
