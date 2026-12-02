import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setLanguage } from '@/i18n';
import { goToRunHive, refusalText, runHiveUrl } from '@/lib/benchmark-run-api';

beforeEach(() => setLanguage('en'));
afterEach(() => vi.unstubAllGlobals());

const refused = (message: string): unknown => ({ body: { error: 'blindness', message } });
const LOCATION = { protocol: 'http:', hostname: '127.0.0.1' };

test('a blindness refusal names the place after the last " in ", and a message without one reads unexpected, never the raw text (#465 review)', () => {
  expect(refusalText(refused('blindness: "a in b" in task X'))).toContain('task X');
  expect(refusalText(refused('blindness: "a in b" in task X'))).not.toContain('b"');
  expect(refusalText(refused('something else entirely'))).toBe(refusalText({ body: { error: 'nope' } }));
});

test('the run Hive URL takes only a port number in range: anything else throws instead of navigating off this host (#465 review)', () => {
  expect(runHiveUrl(4321, LOCATION)).toBe('http://127.0.0.1:4321/');
  for (const port of [0, 65_536, 1.5, '1@evil.com' as unknown as number]) expect(() => runHiveUrl(port, LOCATION)).toThrow();
});

test('goToRunHive asks the app for the run window when the bridge has it, and navigates when it does not; both check the port (#1084)', async () => {
  const assign = vi.fn();
  vi.stubGlobal('location', { ...LOCATION, assign });
  await goToRunHive(4321);
  expect(assign).toHaveBeenCalledWith('http://127.0.0.1:4321/');
  const openRunHive = vi.fn(async () => undefined);
  vi.stubGlobal('hive', { openRunHive });
  await goToRunHive(4322);
  expect(openRunHive).toHaveBeenCalledWith(4322);
  expect(assign).toHaveBeenCalledTimes(1);
  await expect(goToRunHive(0)).rejects.toThrow();
  expect(openRunHive).toHaveBeenCalledTimes(1);
});

test('an open the app refused rejects, so the caller shows its toast (#1084)', async () => {
  vi.stubGlobal('hive', { openRunHive: vi.fn(async () => { throw new Error('no daemon secret for the run\'s port'); }) });
  await expect(goToRunHive(4321)).rejects.toThrow('no daemon secret');
});
