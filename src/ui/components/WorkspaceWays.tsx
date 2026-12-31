import { PlusIcon } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import { openNewWorkspace } from '@/lib/new-workspace';

/** The two ways to a workspace (#1400), always in this order: a folder that exists, through Settings, and one the Hive makes. */
export function WorkspaceItems({ onAddFolder }: { onAddFolder(): void }) {
  return (
    <>
      <DropdownMenuItem onSelect={onAddFolder}>{t('workspace.addFolder')}</DropdownMenuItem>
      <DropdownMenuItem onSelect={openNewWorkspace}>{t('workspace.newEmpty')}</DropdownMenuItem>
    </>
  );
}

/** The sidebar's foot: a menu that opens over it. */
export function WorkspaceFoot({ onAddFolder }: { onAddFolder(): void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="flex shrink-0 cursor-pointer items-center gap-1.5 border-t px-3 py-2 text-muted-foreground text-xs hover:text-foreground">
          <PlusIcon className="size-3" />
          {t('activities.addWorkspace')}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start"><WorkspaceItems onAddFolder={onAddFolder} /></DropdownMenuContent>
    </DropdownMenu>
  );
}
