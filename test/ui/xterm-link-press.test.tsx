import { fireEvent } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { linkFiles, linkTaskRefs } from '@/lib/xterm-setup';
import { FakeTerminal } from './xterm-fakes';

test('a press on a hovered Hive link stops at the screen, so a mouse-tracking TUI gets no report of it; a press off a link still reaches xterm\'s report (#1144)', () => {
  // xterm's Linkifier listens on .xterm-screen, its mouse report on the parent element: the parent's listener stands in for the report
  const term = new FakeTerminal() as FakeTerminal & { element?: HTMLElement };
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
  type Hovered = { hover(event: MouseEvent, text: string): void; leave(event: MouseEvent, text: string): void };
  for (const provider of term.providers) {
    let links: Hovered[] = [];
    provider.provideLinks(1, (found) => { links = (found ?? []) as unknown as Hovered[]; });
    const [link] = links;
    link.hover(new MouseEvent('mousemove'), '');
    fireEvent.mouseDown(screen, { button: 0 });
    expect(reported).not.toHaveBeenCalled();
    link.leave(new MouseEvent('mousemove'), '');
    fireEvent.mouseDown(screen, { button: 0 });
    expect(reported).toHaveBeenCalledTimes(1);
    reported.mockClear();
  }
});
