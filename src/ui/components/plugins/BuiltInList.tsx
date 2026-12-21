import { useId } from 'react';
import { BUILT_INS } from '../../../template';
import type { BuiltIns } from '../../../types';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import { BUILT_IN_WHAT, builtInShown, type BuiltInName } from '@/lib/variable-view';
import { renderFor, type WorkspaceRenders } from '@/lib/workspace-values';

function BuiltInLine({ name, workspace, builtIns, isDimmed }: { name: BuiltInName; workspace: string; builtIns: BuiltIns; isDimmed: boolean }) {
  const { text, isAbsent } = builtInShown(name, workspace, builtIns);
  return (
    <div className={`grid grid-cols-[8px_minmax(0,1fr)_auto] items-center gap-1.5 text-xs ${isDimmed ? 'opacity-40' : ''}`}>
      <WorkspaceSquare name={workspace} title={workspace} />
      <span title={`${name} · ${workspace}`} className={`truncate ${isAbsent ? 'text-muted-foreground' : 'font-mono text-foreground'}`}>{text}</span>
    </div>
  );
}

/** The variables pane's read-only built-ins (#742): what every template may read without declaring, a line per workspace each, from the
 * workspace's Settings. Nothing here is focusable; "view as" dims the other workspaces' lines as it does the variables'. */
export function BuiltInList({ workspaces, values, viewAs }: { workspaces: readonly string[]; values: WorkspaceRenders; viewAs?: string }) {
  const id = useId();
  const targets = workspaces.map((w) => renderFor(values, w));
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5 pt-2">
      <span id={id} className="text-muted-foreground">{t('variables.builtIns.title')}</span>
      <p className="text-muted-foreground">{t('variables.builtIns.hint')}</p>
      <ul aria-labelledby={id} className="flex flex-col gap-1">
        {BUILT_INS.map((name) => (
          <li key={name} aria-label={name} className="flex flex-col gap-1 rounded-md border px-2 py-1.5">
            <span className="truncate font-mono font-semibold">{name}</span>
            <span className="text-muted-foreground">{t(BUILT_IN_WHAT[name])}</span>
            {targets.map((target) => (
              <BuiltInLine key={target.name} name={name} workspace={target.name} builtIns={target.builtIns} isDimmed={viewAs !== undefined && viewAs !== target.name} />
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
