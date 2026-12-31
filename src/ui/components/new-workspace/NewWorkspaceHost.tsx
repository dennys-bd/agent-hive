import { useCallback, useEffect, useRef, useState } from 'react';
import { Confirm } from '@/components/Confirm';
import { type FolderToAdd, NewWorkspaceDialog } from '@/components/new-workspace/NewWorkspaceDialog';
import { StepsDialog } from '@/components/new-workspace/StepsDialog';
import { t } from '@/i18n';
import { clearNewWorkspace, type Creation, hideNewWorkspace, type NewWorkspaceEvent, onNewWorkspace, useNewWorkspace } from '@/lib/new-workspace';
import { causeOf, problemLine, pushFailureText } from '@/lib/new-workspace-words';
import { toast } from '@/lib/toast';
import { NEW_WORKSPACE_BRANCH } from '../../../new-workspace-types';
import { hostName } from '../../../repo-host';
import type { Workspace } from '../../../types';

export interface NewWorkspaceHostProps {
  workspaces: readonly Pick<Workspace, 'path' | 'machine'>[];
  onSaved(): void; // the config has one more workspace
  onOpen(name: string, isForced?: boolean): boolean; // false: Settings has something unsaved and stays
  onAddFolder(folder: FolderToAdd): void; onOpenAccounts(): void;
}
type Open = NewWorkspaceHostProps['onOpen'];
type Ask = (name: string) => void; // a toast's open: Settings with something unsaved asks before it goes

const plain = (text: string): string => text.replaceAll('`', '').replace(/\[([^\]]+)\]/g, '$1'); // a toast draws neither code nor links

function noWorkspaceText({ at, form, failure }: Creation): string {
  if (at === 'workspace') return `${t('newWorkspace.saveFailed', { error: failure?.code === 'error' ? failure.words : '' })} ${t('newWorkspace.saveFailed.closeNote')}`;
  if (failure?.code !== 'folder' || form === undefined) return '';
  const [problem] = failure.problems;
  return problem === undefined ? t('newWorkspace.folderFailed', { words: failure.words ?? '' }) : plain(problemLine(problem, { machine: form.machine, folder: form.parent }));
}

// What is left, when nobody was looking or when Settings kept the page
function tellFailure(creation: Creation, ask: Ask): void {
  const { at, form, failure, url = '' } = creation;
  if (form === undefined || failure === undefined) return;
  const { name, remote } = form;
  if (at === 'folder' || at === 'workspace' || remote === undefined || failure.code === 'folder') {
    toast.error(t('newWorkspace.toast.noWorkspace', { name }), { description: noWorkspaceText(creation) });
    return;
  }
  const action = { label: t('newWorkspace.toast.open'), onClick: () => { ask(name); } };
  if (at === 'remote') {
    toast.error(t('newWorkspace.toast.noRemote', { name }), { description: t('newWorkspace.toast.noRemote.text', { cause: causeOf(failure, remote) }), action });
    return;
  }
  const description = failure.code === 'silent' ? t('newWorkspace.toast.noPush.text', { host: hostName(remote.account.host), url }) : pushFailureText(failure, remote);
  toast.error(t('newWorkspace.toast.noPush', { name }), { description, action });
}

function tellDone({ isOpen, form, place, url }: Creation, open: Open, ask: Ask): void {
  if (form === undefined) return;
  const { name, remote } = form;
  const description = [place?.path, NEW_WORKSPACE_BRANCH, url?.replace('https://', '')].filter((part) => part !== undefined).join(' · ');
  const page = url === undefined || remote === undefined ? undefined : { label: t('newWorkspace.toast.openHost', { host: hostName(remote.account.host) }), onClick: () => { window.open(url, '_blank', 'noreferrer'); } };
  const isShown = isOpen && open(name);
  // the page's button takes the toast's second slot when the workspace still has to be opened
  const actions = isShown ? { action: page } : { action: { label: t('newWorkspace.toast.open'), onClick: () => { ask(name); } }, cancel: page };
  toast.success(t('newWorkspace.toast.created', { name }), { description, ...actions });
}

/** The dialogs of a new empty workspace and what its end does (#1400). Outside the dashboard, which is inert under Settings. */
export function NewWorkspaceHost(props: NewWorkspaceHostProps) {
  const creation = useNewWorkspace();
  const latest = useRef(props);
  latest.current = props;
  const [asked, setAsked] = useState<string>(); // the workspace whose opening would drop Settings' edits
  const ask = useCallback((name: string): void => { if (!latest.current.onOpen(name)) setAsked(name); }, []);
  useEffect(() => onNewWorkspace((event: NewWorkspaceEvent) => {
    if (event.kind === 'saved') { latest.current.onSaved(); return; }
    const ended = event.creation;
    if (ended.phase !== 'done' && ended.isOpen) return; // the dialog says it
    clearNewWorkspace();
    if (ended.phase === 'done') tellDone(ended, latest.current.onOpen, ask);
    else tellFailure(ended, ask);
  }), [ask]);
  if (asked !== undefined) {
    return (
      <Confirm
        open title={t('confirm.title.discardSettings')} message={t('settings.discard.message')} confirmLabel={t('settings.discard.confirm')}
        onOpenChange={(open) => { if (!open) setAsked(undefined); }} onConfirm={() => { props.onOpen(asked, true); }}
      />
    );
  }
  if (creation === undefined || !creation.isOpen) return null;
  const { phase, at, form } = creation;
  const leave = (then: () => void) => (): void => { clearNewWorkspace(); then(); };
  const close = (): void => {
    if (phase === 'creating') { hideNewWorkspace(); return; }
    clearNewWorkspace();
    if (phase !== 'failed' || at === 'workspace' || form === undefined) return;
    if (!props.onOpen(form.name)) tellFailure(creation, ask); // the user chose to go on without what is left
  };
  if (phase === 'form' || form === undefined) {
    return <NewWorkspaceDialog creation={creation} workspaces={props.workspaces} onClose={close} onAddFolder={(folder) => leave(() => props.onAddFolder(folder))()} onOpenAccounts={leave(props.onOpenAccounts)} />;
  }
  return <StepsDialog key={phase} creation={creation} form={form} onClose={close} onOpenAccounts={leave(props.onOpenAccounts)} />;
}
