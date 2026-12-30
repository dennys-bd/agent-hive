import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type SectionEntry, SidebarSections } from '@/components/monitor/SidebarSection';
import { setLanguage } from '@/i18n';
import { type MonitorSection, readMonitorView } from '@/lib/monitor-view';
import { readView, resetViewState } from '@/lib/view-state';

// jsdom has no layout: every section is drawn at these heights, whatever its style says
const DRAWN: Record<string, number> = { machine: 150, daemon: 120, activities: 400 };
const ENTRIES: SectionEntry[] = [
  { id: 'machine', title: 'máquina', aside: <span>10 núcleos</span>, body: <p>cpu</p> },
  { id: 'daemon', title: 'daemon', body: <p>rss</p> },
  { id: 'activities', title: 'atividades', body: <p>lista</p> },
];
const section = (id: MonitorSection): HTMLElement => document.querySelector<HTMLElement>(`[data-section="${id}"]`)!;
const toggle = (title: string): HTMLElement => screen.getByRole('button', { name: `seção ${title}` });
const edge = (title: string): HTMLElement => screen.getByRole('separator', { name: `redimensionar ${title}` });
const edges = (): (string | null)[] => screen.queryAllByRole('separator').map((s) => s.getAttribute('aria-label'));

beforeEach(() => {
  setLanguage('pt');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })));
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return DRAWN[this.dataset.section ?? ''] ?? 0; });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test('each open section but the last has an edge; the last takes the rest; closing it hands both to the one before (#969)', () => {
  render(<SidebarSections sections={ENTRIES} />);
  expect(screen.getByText('10 núcleos')).toBeInTheDocument();
  expect(edges()).toEqual(['redimensionar máquina', 'redimensionar daemon']);
  expect(section('machine').style.height).toBe(''); // its content's
  expect(section('activities')).toHaveClass('flex-[1_1_0]', 'min-h-[200px]');
  fireEvent.click(toggle('atividades'));
  expect(toggle('atividades')).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('lista')).not.toBeVisible(); // still mounted
  expect(edges()).toEqual(['redimensionar máquina']);
  expect(section('daemon')).toHaveClass('flex-[1_1_0]');
});

test('a section open in the state but not drawn is not the last open one (#969)', () => {
  render(<SidebarSections sections={ENTRIES.slice(0, 2)} />);
  expect(readMonitorView().sections.activities.isOpen).toBe(true);
  expect(edges()).toEqual(['redimensionar máquina']);
  expect(section('daemon')).toHaveClass('flex-[1_1_0]');
});

test('an edge says what it is, how it moves and its bounds (#969)', () => {
  render(<SidebarSections sections={ENTRIES} />);
  expect(edge('máquina')).toHaveAttribute('title', 'arraste ou use as setas para redimensionar');
  expect(edge('máquina')).toHaveAttribute('tabindex', '0');
  expect(edge('máquina')).toHaveAttribute('aria-valuemin', '60');
  expect(edge('máquina')).toHaveAttribute('aria-valuenow', '150');
  expect(edge('máquina')).toHaveAttribute('aria-valuemax', '350');
});

test('a drag draws the height as it moves, holds the others, stops with the last at 200 and writes once, on release (#969)', () => {
  render(<SidebarSections sections={ENTRIES} />);
  fireEvent.pointerDown(edge('máquina'), { pointerId: 1, button: 0, clientY: 300 });
  fireEvent.pointerMove(edge('máquina'), { pointerId: 1, clientY: 340 });
  expect(section('machine')).toHaveStyle({ height: '190px' });
  expect(section('daemon')).toHaveStyle({ height: '120px' });
  fireEvent.pointerMove(edge('máquina'), { pointerId: 1, clientY: 2000 });
  expect(section('machine')).toHaveStyle({ height: '350px' });
  expect(readView('monitor')).toBeUndefined();
  fireEvent.lostPointerCapture(edge('máquina'), { pointerId: 1 });
  expect(readMonitorView().sections).toEqual({ machine: { isOpen: true, height: 350 }, daemon: { isOpen: true, height: 120 }, activities: { isOpen: true } });
  fireEvent.pointerMove(edge('máquina'), { pointerId: 1, clientY: 0 });
  expect(section('machine')).toHaveStyle({ height: '350px' }); // the drag ended with the capture
});

test('a press with no move writes nothing; nor does an unmount mid-drag, or a section toggled mid-drag, which ends it (#969)', () => {
  const { unmount } = render(<SidebarSections sections={ENTRIES} />);
  const press = (): void => { fireEvent.pointerDown(edge('máquina'), { pointerId: 1, button: 0, clientY: 300 }); };
  press();
  fireEvent.pointerMove(edge('máquina'), { pointerId: 1, clientY: 300 });
  fireEvent.lostPointerCapture(edge('máquina'), { pointerId: 1 });
  expect(readView('monitor')).toBeUndefined();
  press();
  fireEvent.pointerMove(edge('máquina'), { pointerId: 1, clientY: 340 });
  fireEvent.click(toggle('daemon'));
  expect(section('machine').style.height).toBe('');
  fireEvent.lostPointerCapture(edge('máquina'), { pointerId: 1 });
  expect(readMonitorView().sections.machine).toEqual({ isOpen: true });
  press();
  fireEvent.pointerMove(edge('máquina'), { pointerId: 1, clientY: 340 });
  unmount();
  expect(readMonitorView().sections.machine).toEqual({ isOpen: true });
});

test('the arrow keys on an edge write 16px more or less and do not scroll; another key passes (#969)', () => {
  render(<SidebarSections sections={ENTRIES} />);
  expect(fireEvent.keyDown(edge('máquina'), { key: 'ArrowDown' })).toBe(false);
  expect(readMonitorView().sections).toMatchObject({ machine: { height: 166 }, daemon: { height: 120 } });
  expect(fireEvent.keyDown(edge('máquina'), { key: 'ArrowUp' })).toBe(false);
  expect(readMonitorView().sections.machine.height).toBe(134); // from the 150 the stub draws
  expect(fireEvent.keyDown(edge('máquina'), { key: 'Enter' })).toBe(true);
});

test('a reload keeps a section\'s open flag and height; a height out of bounds is held when drawn (#969)', () => {
  render(<SidebarSections sections={ENTRIES} />);
  fireEvent.keyDown(edge('máquina'), { key: 'ArrowDown' });
  fireEvent.click(toggle('daemon'));
  const stored: unknown = JSON.parse(JSON.stringify(readView('monitor')));
  cleanup();
  resetViewState({ monitor: stored });
  render(<SidebarSections sections={ENTRIES} />);
  expect(section('machine')).toHaveStyle({ height: '166px' });
  expect(toggle('daemon')).toHaveAttribute('aria-expanded', 'false');
  cleanup();
  resetViewState({ monitor: { sections: { machine: { isOpen: true, height: 9000 } } } });
  render(<SidebarSections sections={ENTRIES} />);
  expect(section('machine')).toHaveStyle({ height: '560px' });
});
