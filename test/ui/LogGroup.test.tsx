import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { LogGroup } from '@/components/settings/LogGroup';
import { setLanguage, t } from '@/i18n';

beforeEach(() => setLanguage('en'));

const COPY = {
  en: [
    'writes only refusals and failures to hive.log',
    'also writes what the Hive did',
    'also writes what the Hive received (debug), never a response or a token',
  ],
  pt: [
    'grava no hive.log só recusas e falhas',
    'grava também o que o Hive fez',
    'grava também o que o Hive recebeu (debug), nunca uma resposta nem um token',
  ],
} as const;

test.each(['en', 'pt'] as const)('the log card shows the three levels in order, each saying what it writes (%s)', (language) => {
  setLanguage(language);
  render(<LogGroup value="info" onChange={vi.fn()} />);
  const card = screen.getByRole('region', { name: t('settings.group.log') });
  const group = within(card).getByRole('radiogroup', { name: t('settings.logLevel') });
  const radios = within(group).getAllByRole('radio');
  expect(radios.map((r) => r.getAttribute('value'))).toEqual(['warn', 'info', 'debug']);
  expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
  (['warn', 'info', 'debug'] as const).forEach((level, i) => {
    expect(within(group).getByRole('radio', { name: level })).toHaveAccessibleDescription(COPY[language][i]);
  });
});

test('choosing a level hands it over', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<LogGroup value="info" onChange={onChange} />);
  await user.click(screen.getByRole('radio', { name: 'debug' }));
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenLastCalledWith('debug');
});
