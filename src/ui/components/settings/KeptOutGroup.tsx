import { useEffect, useRef, useState } from 'react';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { sendJson, WriteCancelled } from '@/lib/api';
import type { SourceDraft } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';
import { toast } from '@/lib/toast';
import { keptOutOf } from '../../../kept-out';
import { onSource } from '../../../tasks';
import type { KeptOutTask, State } from '../../../types';

const SHOWN = 8; // the rows before "show all"

// The calls under way, each with the place its row had: once the state drops the row, the line says it and the focus moves on
function useLetIn(source: string, kept: readonly KeptOutTask[], focusAt: (index: number) => void) {
  const asked = useRef(new Map<string, { id: string; index: number }>());
  const [said, setSaid] = useState('');
  // every render: the row goes when a new state arrives, which may be before or after the answer
  useEffect(() => {
    for (const [itemId, { id, index }] of asked.current) {
      if (kept.some((k) => k.itemId === itemId)) continue;
      asked.current.delete(itemId);
      setSaid(id);
      if (document.activeElement === document.body) focusAt(index); // the button went with its row; a focus the user moved stays
    }
  });
  const letIn = ({ itemId, id }: KeptOutTask, index: number): void => {
    if (asked.current.has(itemId)) return;
    asked.current.set(itemId, { id, index });
    sendJson('DELETE', `/sources/${encodeURIComponent(source)}/kept-out/${encodeURIComponent(itemId)}`).catch((err: unknown) => {
      asked.current.delete(itemId);
      if (!(err instanceof WriteCancelled)) toast.error(t('settings.source.keptOut.failed', { id: `#${id}` }));
    });
  };
  return { letIn, said };
}

interface KeptOutGroupProps { source: Pick<SourceDraft, 'id' | 'savedName'>; state?: State }

/** The source's tasks the user deleted and kept out (#1392), the last deleted first. "let back in" acts at once, outside the form's save. The
 * list is read under the saved name, so an unsaved rename still shows it; a source not saved yet keeps nothing out. */
export function KeptOutGroup({ source, state }: KeptOutGroupProps) {
  const [isOpen, setIsOpen] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const kept = state === undefined ? [] : keptOutOf(state, source.savedName);
  const buttons = (): HTMLButtonElement[] => [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-let-in]') ?? [])];
  const { letIn, said } = useLetIn(source.savedName, kept, (index) => {
    const all = buttons();
    (all[Math.min(index, all.length - 1)] ?? titleRef.current)?.focus();
  });
  useEffect(() => {
    if (isOpen) listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-let-in]')[SHOWN]?.focus();
  }, [isOpen]);
  if (source.savedName === '') return null;
  const titles = new Map((onSource(state?.trees, source.savedName)?.members ?? []).map((m) => [m.itemId, m]));
  const rows = isOpen ? kept : kept.slice(0, SHOWN);
  return (
    <SettingsGroup title="settings.source.keptOut" hint="settings.source.keptOut.hint" anchor={settingAnchor('settings.source.keptOut', source.id)} titleRef={titleRef}>
      {kept.length === 0 && <p className="text-muted-foreground text-xs">{t('settings.source.keptOut.none')}</p>}
      {kept.length > 0 && (
        <ul ref={listRef} className="flex flex-col divide-y rounded-md border">
          {rows.map((entry, index) => {
            const known = titles.get(entry.itemId);
            return (
              <li key={entry.itemId} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                <span className="shrink-0 text-muted-foreground">#{entry.id}</span>
                {known && <a href={known.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-review hover:underline">{known.title}</a>}
                <Button type="button" variant="ghost" size="sm" className="ml-auto shrink-0" data-let-in aria-label={t('settings.source.keptOut.letIn.of', { id: `#${entry.id}` })} onClick={() => letIn(entry, index)}>
                  {t('settings.source.keptOut.letIn')}
                </Button>
              </li>
            );
          })}
          {rows.length < kept.length && (
            <li className="flex justify-center px-3 py-1.5">
              <Button type="button" variant="ghost" size="sm" onClick={() => setIsOpen(true)}>{t('settings.source.keptOut.all', { n: kept.length })}</Button>
            </li>
          )}
        </ul>
      )}
      {/* always there, so a screen reader announces what lands in it; empty, it takes no gap */}
      <p role="status" className="text-muted-foreground text-xs empty:absolute">{said === '' ? '' : t('settings.source.keptOut.said', { id: `#${said}` })}</p>
    </SettingsGroup>
  );
}
