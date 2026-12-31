import { useRef } from 'react';
import { Rich, TextButton } from '@/components/new-workspace/Rich';
import { PageLink } from '@/components/settings/MachineRow';
import { Line, WorkspaceLines, WslSwitch } from '@/components/settings/WorkspaceMachine';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { WorkspaceRows } from '@/hooks/use-workspace-rows';
import { t } from '@/i18n';
import { placeExample, problemLine } from '@/lib/new-workspace-words';
import type { WorkspaceDraft } from '@/lib/settings-form';
import { settingAnchor } from '@/lib/settings-search';
import { isWindows } from '@/lib/shortcut-bindings';
import { toast } from '@/lib/toast';
import { GIT_FOR_WINDOWS_URL } from '../../../git-for-windows';
import type { NewWorkspaceProblem } from '../../../new-workspace-types';
import { LOCAL_MACHINE, type MachineId } from '../../../types';

// What the user fixes elsewhere, and then asks to be looked at again
const FIXED_OUTSIDE = new Set<NewWorkspaceProblem['code']>(['machine', 'no_git', 'no_identity']);

interface ProblemProps { problem: NewWorkspaceProblem; machine: MachineId; folder: string; onAgain(): void; onAddFolder(): void }
function Problem({ problem, machine, folder, onAgain, onAddFolder }: ProblemProps) {
  const isGitPage = problem.code === 'no_git' && machine === LOCAL_MACHINE && isWindows();
  return (
    <Line tone="bad">
      <Rich text={problemLine(problem, { machine, folder })} onLink={problem.code === 'not_empty' ? onAddFolder : undefined} />
      {isGitPage && <> <PageLink url={GIT_FOR_WINDOWS_URL} label={new URL(GIT_FOR_WINDOWS_URL).host} /></>}
      {FIXED_OUTSIDE.has(problem.code) && <> · <TextButton onClick={onAgain}>{t('newWorkspace.checkAgain')}</TextButton></>}
    </Line>
  );
}

export interface PlaceFieldsProps {
  id: string; row: WorkspaceDraft; rows: WorkspaceRows; name: string; machine: MachineId; finalPath: string;
  problems: readonly NewWorkspaceProblem[]; words?: string; // the folder's own; words: git's, from a failed first step
  isExistingFolder: boolean; onAgain(): void; onAddFolder(): void;
}

/** Where the workspace goes (#1400): the parent folder, with the WSL switch and lines of a Settings row, and the folder it makes. */
export function PlaceFields({ id, row, rows, name, machine, finalPath, problems, words, isExistingFolder, onAgain, onAddFolder }: PlaceFieldsProps) {
  const field = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const { facts, machines } = rows;
  const again = (): void => { onAgain(); field.current?.focus(); };
  const choose = (): void => { window.hive?.chooseFolder().then((path) => { if (path) rows.pick(row.id, path); }, (err: Error) => toast.error(err.message)); };
  // the row's own line says a refused place once its field is left, and an empty folder on a Windows with WSL
  const shown = problems.filter(({ code }) => code !== 'place' || facts === undefined);
  const isEmpty = row.path.trim() === '' && facts?.wsl !== true;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={id}>{t('newWorkspace.parent')}</Label>
      <div className="flex min-w-0 items-end gap-2">
        <div id={settingAnchor('settings.workspaces.path', row.id)} className="min-w-0 flex-1">
          <Input
            ref={field} id={id} className="font-mono" value={row.path} autoComplete="off" spellCheck={false} aria-describedby={`${id}-place ${id}-final ${id}-problems`}
            aria-invalid={row.problem !== undefined || shown.length > 0 ? true : undefined}
            onChange={(e) => rows.type(row.id, e.target.value, (e.nativeEvent as InputEvent).inputType === 'insertFromPaste')} onBlur={() => rows.leave(row.id)}
          />
        </div>
        {window.hive && <Button type="button" variant="outline" onClick={choose}>{t('settings.workspaces.choose')}</Button>}
      </div>
      {facts?.wsl && <WslSwitch ref={toggle} row={row} name={name.trim() || t('newWorkspace.title')} facts={facts} onTurn={(isOn) => rows.turn(row.id, isOn)} />}
      {facts && machines && <WorkspaceLines id={`${id}-place`} row={row} machines={machines} facts={facts} onTurnOn={() => { rows.turn(row.id, true); toggle.current?.focus(); }} />}
      {isEmpty && <div role="status"><Line><Rich text={t('newWorkspace.noParent', { example: placeExample() })} /></Line></div>}
      <p id={`${id}-final`} className="flex min-w-0 flex-col gap-0.5 rounded-md bg-muted px-2.5 py-1.5 text-xs">
        <span className="text-muted-foreground">{t('newWorkspace.finalPath')}</span>
        <span className="font-mono [overflow-wrap:anywhere]">{finalPath}</span>
      </p>
      <div id={`${id}-problems`} role="alert" className="flex flex-col gap-1.5 empty:hidden">
        {shown.map((problem) => <Problem key={problem.code} problem={problem} machine={machine} folder={row.path.trim()} onAgain={again} onAddFolder={onAddFolder} />)}
        {words !== undefined && <Line tone="bad">{t('newWorkspace.folderFailed', { words })}</Line>}
      </div>
      {isExistingFolder && <div role="status"><Line>{t('newWorkspace.folderEmpty')}</Line></div>}
    </div>
  );
}
