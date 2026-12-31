import { CheckIcon, CircleIcon, XIcon } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { type DialogAction, DialogBase } from '@/components/DialogBase';
import { MOD_ENTER } from '@/components/new-workspace/NewWorkspaceDialog';
import { RemoteFields } from '@/components/new-workspace/RemoteFields';
import { Spinner } from '@/components/ui/spinner';
import { type NewRemoteForm, useNewRemote } from '@/hooks/use-new-remote';
import { type MessageKey, t } from '@/i18n';
import { type Creation, type HostFailure, type NewWorkspaceForm, retryCreation, type StepFailure, type StepName, stepsOf } from '@/lib/new-workspace';
import { pushFailureText, remoteFailureText } from '@/lib/new-workspace-words';
import { NEW_WORKSPACE_BRANCH } from '../../../new-workspace-types';

type StepState = 'done' | 'running' | 'todo' | 'failed';
const ICON: Record<StepState, ReactNode> = {
  done: <CheckIcon aria-hidden className="size-3.5" />, running: <Spinner />,
  todo: <CircleIcon aria-hidden className="size-3.5 text-muted-foreground" />, failed: <XIcon aria-hidden className="size-3.5 text-destructive" />,
};

function wordOf(step: StepName, state: StepState, failure: StepFailure | undefined): MessageKey {
  if (state === 'done') return 'newWorkspace.word.done';
  if (state === 'todo') return 'newWorkspace.word.todo';
  if (state === 'running') return step === 'push' ? 'newWorkspace.word.pushing' : 'newWorkspace.word.creating';
  // the host said no, against a host that said nothing or a step of this computer
  return failure === undefined || ['silent', 'error', 'folder'].includes(failure.code) ? 'newWorkspace.word.failed' : 'newWorkspace.word.refused';
}

function detailOf(step: StepName, { place }: Creation, { name, parent, remote }: NewWorkspaceForm): string {
  if (step === 'folder') return `${place?.path ?? parent} · ${NEW_WORKSPACE_BRANCH}`;
  if (step === 'workspace') return name;
  if (step === 'push') return `origin/${NEW_WORKSPACE_BRANCH}`;
  return remote === undefined ? '' : `${remote.account.host}/${remote.owner}/${remote.repository} · ${t(remote.isPrivate ? 'newWorkspace.private' : 'newWorkspace.public')}`;
}

function Steps({ creation, form }: { creation: Creation; form: NewWorkspaceForm }) {
  const steps = stepsOf(form);
  const at = steps.indexOf(creation.at);
  const stateOf = (index: number): StepState => (index < at ? 'done' : index > at ? 'todo' : creation.phase === 'failed' ? 'failed' : 'running');
  return (
    <ol aria-label={t('newWorkspace.steps')} className="flex flex-col gap-2">
      {steps.map((step, index) => {
        const state = stateOf(index);
        return (
          <li key={step} data-state={state} className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-2 text-[13px]">
            {ICON[state]}
            <span>{t(`newWorkspace.step.${step}`)}</span>
            <span className={state === 'failed' ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}>{t(wordOf(step, state, creation.failure))}</span>
            <span className="col-start-2 font-mono text-muted-foreground text-xs [overflow-wrap:anywhere]">{detailOf(step, creation, form)}</span>
          </li>
        );
      })}
    </ol>
  );
}

function reasonOf({ at, failure }: Creation, { remote }: NewWorkspaceForm): string {
  if (failure === undefined || failure.code === 'folder') return '';
  const host: HostFailure = failure;
  if (at === 'workspace' || remote === undefined) return t('newWorkspace.saveFailed', { error: host.code === 'error' ? host.words : host.code });
  return at === 'remote' ? remoteFailureText(host, remote) : pushFailureText(host, remote);
}

const leaveKey = ({ phase, at }: Creation): MessageKey => {
  if (phase !== 'failed' || at === 'workspace') return 'newWorkspace.close';
  return at === 'remote' ? 'newWorkspace.openWithoutRemote' : 'newWorkspace.openWithoutPush';
};

function primaryOf({ phase, at }: Creation, remote: NewRemoteForm): DialogAction {
  if (phase !== 'failed') return { label: <><Spinner /> {t('newWorkspace.word.creating')}</>, disabled: true, onConfirm: () => undefined };
  const isRemote = at === 'remote';
  return { label: t('newWorkspace.retry'), shortcut: MOD_ENTER(), staysOpen: true, disabled: isRemote && remote.isBlocked, onConfirm: () => retryCreation(isRemote ? remote.remote : undefined) };
}

/** The creation's steps (#1400), while it runs and after one failed. The host mounts it again for each phase, so the focus starts on close
 *  and the remote's fields start from what was last sent. */
export function StepsDialog({ creation, form, onClose, onOpenAccounts }: { creation: Creation; form: NewWorkspaceForm; onClose(): void; onOpenAccounts(): void }) {
  const id = useId();
  const isFailed = creation.phase === 'failed';
  const isRemoteOpen = isFailed && creation.at === 'remote';
  const machine = creation.place?.machine ?? form.machine; // where step 1 put it: a /home/… sent as local lands on the default distro
  const remote = useNewRemote({ initial: isRemoteOpen ? form.remote : undefined, name: form.name, machine, isRetry: true });
  const note: MessageKey = !isFailed ? 'newWorkspace.background' : creation.at === 'workspace' ? 'newWorkspace.saveFailed.closeNote' : 'newWorkspace.closeNote';
  return (
    <DialogBase open title={t('newWorkspace.title')} primaryKey="mod" cancelLabel={t(leaveKey(creation))} primary={primaryOf(creation, remote)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <div className="-mx-1 flex max-h-[65vh] min-w-0 flex-col gap-4 overflow-y-auto px-1">
        <Steps creation={creation} form={form} />
        {isFailed && <p role="alert" className="text-[13px] [overflow-wrap:anywhere]">{reasonOf(creation, form)}</p>}
        {isRemoteOpen && <RemoteFields id={id} form={remote} machine={machine} onOpenAccounts={onOpenAccounts} />}
        <p className="text-muted-foreground text-xs">{t(note)}</p>
      </div>
    </DialogBase>
  );
}
