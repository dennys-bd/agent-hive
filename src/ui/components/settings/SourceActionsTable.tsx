import type { SourceAction } from '../../../types';
import { SourceActions } from '@/components/settings/SourceActions';
import type { StageSource } from '@/components/settings/StageEditor';
import { t } from '@/i18n';
import { withEntry } from '@/lib/settings-stages';

interface SourceActionsTableProps {
  label: string; // the table's name
  column: string; // when the actions run: the second column's head, and each add button's
  value: Record<string, SourceAction[]>; // by source row id
  sources: StageSource[];
  onChange(value: Record<string, SourceAction[]>): void;
}

/** One row per source with its action chips (#134, #515): a transition's, and the end's (#1393). */
export function SourceActionsTable({ label, column, value, sources, onChange }: SourceActionsTableProps) {
  return (
    <table aria-label={label} className="w-full rounded-md border text-sm">
      <thead>
        <tr className="border-b text-left text-muted-foreground text-xs">
          <th className="px-3 py-2 font-medium">{t('settings.stages.exit.source')}</th>
          <th className="px-3 py-2 font-medium">{column}</th>
        </tr>
      </thead>
      <tbody>
        {sources.map((b) => (
          <tr key={b.id} className="border-b last:border-b-0">
            <td className="w-40 px-3 py-2">{b.name}</td>
            <td className="px-3 py-2">
              <SourceActions list={value[b.id] ?? []} source={b} onStart={false} when={column} onChange={(next) => onChange(withEntry(value, b.id, next.length > 0 ? next : undefined))} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
