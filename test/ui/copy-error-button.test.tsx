import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Toaster } from '@/components/ui/sonner';
import { setLanguage } from '@/i18n';
import { toast } from '@/lib/toast';

const writeText = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  setLanguage('en');
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
// sonner keeps its toasts outside React: one left open would show in the next test
afterEach(() => { act(() => { toast.dismiss(); }); });

test('the copy button copies the title and the description, says so, and the toast stays', async () => {
  const onDismiss = vi.fn();
  render(<Toaster />);
  act(() => { toast.error('Could not start', { description: 'spawn ENOENT', onDismiss }); });
  fireEvent.click(await screen.findByRole('button', { name: 'copy' }));
  expect(await screen.findByRole('button', { name: 'copied' })).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledWith('Could not start\nspawn ENOENT');
  expect(screen.getByText('Could not start')).toBeInTheDocument();
  expect(onDismiss).not.toHaveBeenCalled();
});

test('a clipboard that refuses shows on the button, with no other toast', async () => {
  writeText.mockRejectedValue(new Error('denied'));
  render(<Toaster />);
  act(() => { toast.error('boom'); });
  fireEvent.click(await screen.findByRole('button', { name: 'copy' }));
  expect(await screen.findByRole('button', { name: 'could not copy' })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1); // one per toast
});

test('the mark goes back to copy after 2 seconds', async () => {
  render(<Toaster />);
  act(() => { toast.error('boom'); });
  fireEvent.click(await screen.findByRole('button', { name: 'copy' }));
  await screen.findByRole('button', { name: 'copied' });
  expect(await screen.findByRole('button', { name: 'copy' }, { timeout: 4000 })).toBeInTheDocument();
});
