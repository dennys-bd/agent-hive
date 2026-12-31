// jsdom lacks what Radix (Popover, Select) and cmdk touch at runtime.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, vi } from 'vitest';
import type { ReactNode } from 'react';
import { resetApprovePresses } from '@/lib/approve-press';
import { resetChecks } from '@/lib/check-session';
import { resetDiagnostics } from '@/lib/diagnostics-store';
import { resetSessions, setSocketFactory } from '@/lib/lsp-session';
import { cancelOrganizing } from '@/lib/monitor-view';
import { resetExpanded } from '@/lib/tree-place';
import { resetViewState } from '@/lib/view-state';

// vitest.config.ts has no `globals: true`, so Testing Library's own auto-cleanup (which looks for a
// global afterEach) never registers: without this, one test's render leaks into the next in the same file.
// organizar's draft (#967) is module state: it goes once the tree is unmounted, so no component hears of it outside act
afterEach(() => { cleanup(); cancelOrganizing(); });

// Radix's focus scope hands the focus back in a timer after its unmount: a file whose last test leaves a menu open would end first, and the timer
// would throw in a jsdom already gone, failing the run with every test green. The real timer, whatever a test fakes
const realSetTimeout = globalThis.setTimeout;
afterAll(() => new Promise<void>((resolve) => { realSetTimeout(resolve, 0); }));

// The view state (#484) is module state: a test's snapshot and pending posts never reach the next test
afterEach(() => { resetViewState(); });

// The approvals being pressed (#1352) are module state too: a request a test never answers would keep the next one's button off
afterEach(() => { resetApprovePresses(); });

// Each activity's open folders (#947) are module state too
afterEach(() => { resetExpanded(); });

// The decomposition writes (#781) are module state too: a dialog opened by one test is never open in the next. Imported lazily: a static
// import here would load the store, and the real sonner with it, before a test file's vi.mock('@/lib/toast') applies
afterEach(async () => { (await import('@/hooks/use-decomposition-write')).resetDecompositionWrites(); });

// The lib measures and positions in a layout jsdom does not have; a plain host div proves the wiring and keeps the DOM shape
// (className on the host, children inside) the Flow tests walk through.
vi.mock('overlayscrollbars-react', async () => {
  const { createElement } = await import('react');
  return {
    OverlayScrollbarsComponent: ({ className, children }: { className?: string; children?: ReactNode }) =>
      createElement('div', { className, 'data-testid': 'os-host' }, children),
  };
});

// The timeline section (#961) reads on mount in every details panel: that GET would shift the fetch counts and mockImplementationOnce chains of
// the panel's other tests. Every file gets an empty timeline that reads nothing; use-timeline's and TimelineSection's own tests take the real one
vi.mock('@/hooks/use-timeline', () => ({ useTimeline: () => ({ read: { kind: 'list', timeline: { events: [] } }, retry: () => {} }) }));

// An error toast reports itself to POST /ui-errors: that request would shift the fetch counts and mockImplementationOnce chains of the many files
// that stub fetch and let the real toast run. ui-error-log's own test takes the real one
vi.mock('@/lib/ui-error-log', () => ({ reportUiError: vi.fn(async () => undefined), flushUiErrors: vi.fn(async () => undefined), resetUiErrors: vi.fn() }));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver = globalThis.ResizeObserver ?? ResizeObserverStub;
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? ((): void => {});
Element.prototype.scrollTo = Element.prototype.scrollTo ?? ((): void => {});
Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture ?? ((): boolean => false);
Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture ?? ((): void => {});
Element.prototype.setPointerCapture = Element.prototype.setPointerCapture ?? ((): void => {});

// jsdom has no matchMedia: applyTheme (#296) and sonner's system theme read it. A light macOS that never changes, unless a test stubs its own.
window.matchMedia = window.matchMedia ?? ((query: string): MediaQueryList => ({
  matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
  addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
}));

// The language servers (#780) are module state: no test opens a real socket, and none sees another's sessions or diagnostics
beforeEach(() => { setSocketFactory(() => ({ send: () => undefined, close: () => undefined, onmessage: null, onclose: null })); });
afterEach(() => { resetSessions(); resetChecks(); resetDiagnostics(); });
