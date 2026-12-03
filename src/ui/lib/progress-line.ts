import type { Worker, WorkerProgress } from '../../types.js';
import { t } from '../i18n.js';
import { compact } from './usage.js';

const shown = ({ text, done, total }: WorkerProgress): string => (done === undefined || total === undefined ? text : `${done}/${total} · ${text}`);

/** A working task's footer (F5F62API-3, decision 5): the newest progress among its live workers, as the worker wrote it, and for the
 * title the same line with its age; undefined when none reported one. */
export function progressLine(workers: readonly Worker[], now: number): { text: string; title: string } | undefined {
  const newest = workers.flatMap((w) => (w.status !== 'empty' && w.progress !== undefined ? [w.progress] : []))
    .reduce<WorkerProgress | undefined>((best, p) => (best === undefined || p.at > best.at ? p : best), undefined); // ISO strings sort by time
  if (newest === undefined) return undefined;
  const text = shown(newest);
  return { text, title: `${text} · ${t('task.progressAge', { time: compact(now - Date.parse(newest.at)) })}` };
}
