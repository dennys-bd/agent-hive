import { fireEvent } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { linkFiles, linkTaskRefs } from '@/lib/xterm-setup';
import { FakeTerminal } from './xterm-fakes';

type Hovered = { hover(event: MouseEvent, text: string): void; leave(event: MouseEvent, text: string): void };
type Tracked = FakeTerminal & { element?: HTMLElement; modes: { mouseTrackingMode: string } };

// xterm's Linkifier listens on .xterm-screen, its mouse report (and its focus and selection) on the parent element: the parent's listener
// stands in for all of them (#1144)
function setup(mouseTrackingMode: string): { term: Tracked; screen: HTMLElement; reported: ReturnType<typeof vi.fn> } {
  const term = new FakeTerminal() as Tracked;
  term.modes = { mouseTrackingMode };
  const element = document.createElement('div');
  const screen = document.createElement('div');
  screen.className = 'xterm-screen';
  element.append(screen);
  term.element = element;
  const reported = vi.fn();
  element.addEventListener('mousedown', reported);
  term.lines = ['see /Users/x/a.ts:3 and #7'];
  linkFiles(term as unknown as Terminal, vi.fn());
  linkTaskRefs(term as unknown as Terminal, '/activities/a-I1/open-ref', () => [], { task: vi.fn(), url: vi.fn() });
  return { term, screen, reported };
}

const firstLink = (term: Tracked, provider: number): Hovered => {
  let links: Hovered[] = [];
  term.providers[provider].provideLinks(1, (found) => { links = (found ?? []) as unknown as Hovered[]; });
  return links[0];
};

test('with mouse tracking on, a left press on a hovered Hive link stops at the screen and focuses the terminal; off a link it reaches xterm (#1144)', () => {
  const { term, screen, reported } = setup('vt200');
  const focus = vi.spyOn(term, 'focus');
  for (const provider of [0, 1]) {
    const link = firstLink(term, provider);
    link.hover(new MouseEvent('mousemove'), '');
    fireEvent.mouseDown(screen, { button: 0 });
    expect(reported).not.toHaveBeenCalled();
    link.leave(new MouseEvent('mousemove'), '');
    fireEvent.mouseDown(screen, { button: 0 });
    expect(reported).toHaveBeenCalledTimes(1);
    reported.mockClear();
  }
  expect(focus).toHaveBeenCalledTimes(2);
});

test('a press on a hovered link reaches xterm with tracking off, with Shift or Alt held (forced selection) and for a button other than the left (#1144)', () => {
  const plain = setup('none');
  firstLink(plain.term, 0).hover(new MouseEvent('mousemove'), '');
  fireEvent.mouseDown(plain.screen, { button: 0 });
  expect(plain.reported).toHaveBeenCalledTimes(1);
  const tui = setup('any');
  firstLink(tui.term, 0).hover(new MouseEvent('mousemove'), '');
  fireEvent.mouseDown(tui.screen, { button: 0, shiftKey: true });
  fireEvent.mouseDown(tui.screen, { button: 0, altKey: true });
  fireEvent.mouseDown(tui.screen, { button: 2 });
  expect(tui.reported).toHaveBeenCalledTimes(3);
});
