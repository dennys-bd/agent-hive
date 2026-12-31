// The creation of a new empty workspace (#1400): its steps run from here, module state as report-store.ts, so closing the dialog does not stop
// them. One at a time per window.
import { useSyncExternalStore } from 'react';
import type { NewRemote, NewWorkspaceProblem, RemoteFailure } from '../../new-workspace-types.js';
import type { MachineId } from '../../types.js';
import { postJson } from './api.js';

export type StepName = 'folder' | 'workspace' | 'remote' | 'push';
const LOCAL_STEPS: readonly StepName[] = ['folder', 'workspace'];
const ALL_STEPS: readonly StepName[] = [...LOCAL_STEPS, 'remote', 'push'];

export interface NewWorkspaceForm { name: string; parent: string; machine: MachineId; remote?: NewRemote }
/** error: what no code of the host's names, as a machine that stopped. Its words are shown as they are. */
export type HostFailure = RemoteFailure | { code: 'error'; words: string };
export type StepFailure = HostFailure | { code: 'folder'; problems: NewWorkspaceProblem[]; words?: string };

export interface Creation {
  isOpen: boolean; // the dialog shows it; false while it goes on in the background
  phase: 'form' | 'creating' | 'failed' | 'done';
  at: StepName; // the step that runs, or the one that failed
  form?: NewWorkspaceForm; // absent on a form nobody submitted yet
  place?: { path: string; machine: MachineId }; // step 1's
  url?: string; // the remote's page
  failure?: StepFailure;
  lost?: string; // the repository whose creation got no answer: a retry of the same one may adopt it
}
/** saved: the workspace is in the config. ended: done, or failed at a step. */
export type NewWorkspaceEvent = { kind: 'saved'; name: string } | { kind: 'ended'; creation: Creation };

let current: Creation | undefined;
let fresh: ReadonlySet<string> = new Set(); // the workspaces created in this window that nothing was started in yet
const views = new Set<() => void>();
const listeners = new Set<(event: NewWorkspaceEvent) => void>();

const subscribe = (view: () => void): (() => void) => {
  views.add(view);
  return () => { views.delete(view); };
};
const draw = (): void => { for (const view of views) view(); };
const emit = (event: NewWorkspaceEvent): void => { for (const listener of [...listeners]) listener(event); };
function patch(next: Partial<Creation>): Creation {
  current = { isOpen: true, phase: 'form', at: 'folder', ...current, ...next };
  draw();
  return current;
}

export const useNewWorkspace = (): Creation | undefined => useSyncExternalStore(subscribe, () => current);
export const useIsFresh = (workspace: string): boolean => useSyncExternalStore(subscribe, () => fresh.has(workspace));
export const stepsOf = (form: NewWorkspaceForm): readonly StepName[] => (form.remote === undefined ? LOCAL_STEPS : ALL_STEPS);

export function onNewWorkspace(listener: (event: NewWorkspaceEvent) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A new form, or the creation that is running in the background. */
export function openNewWorkspace(): void {
  if (current?.phase !== 'creating') current = undefined;
  patch({ isOpen: true });
}
export function hideNewWorkspace(): void { if (current !== undefined) patch({ isOpen: false }); }
export function clearNewWorkspace(): void {
  current = undefined;
  draw();
}
export function forgetFresh(workspace: string): void {
  if (!fresh.has(workspace)) return;
  fresh = new Set([...fresh].filter((name) => name !== workspace));
  draw();
}

const targetOf = ({ account, owner, repository }: NewRemote): string => [account.host, account.login, account.from, owner, repository].join('/');

// One request per step. The server keeps nothing between two of them, so each says all it needs
async function call(step: StepName, form: NewWorkspaceForm): Promise<Partial<Creation>> {
  const { name, parent, machine, remote } = form;
  if (step === 'folder') return { place: await postJson<{ path: string; machine: MachineId }>('/new-workspace/folder', { name, parent, machine }) };
  if (step === 'workspace') {
    await postJson('/new-workspace/workspace', { name, ...current?.place });
    return {};
  }
  const canAdopt = step === 'remote' && remote !== undefined && current?.lost === targetOf(remote);
  return postJson<{ url: string }>(`/new-workspace/${step}`, { workspace: name, remote, ...(canAdopt ? { adopt: true } : {}) });
}

function failureFrom(step: StepName, err: unknown): StepFailure {
  const { message, body } = err as { message: string; body?: { problems?: NewWorkspaceProblem[]; failure?: RemoteFailure } };
  if (step !== 'folder') return body?.failure ?? { code: 'error', words: message };
  const problems = body?.problems ?? [];
  return { code: 'folder', problems, ...(problems.length === 0 ? { words: message } : {}) };
}

function failed(step: StepName, form: NewWorkspaceForm, err: unknown): Creation {
  const failure = failureFrom(step, err);
  // error: this try never reached the host, so what the one before it may have created still stands
  const lost = step === 'remote' && form.remote !== undefined && failure.code === 'silent' ? targetOf(form.remote) : failure.code === 'error' ? current?.lost : undefined;
  // a refused folder wrote nothing that stays, so the whole form comes back
  return patch({ phase: step === 'folder' ? 'form' : 'failed', failure, lost });
}

async function run(form: NewWorkspaceForm, from: StepName): Promise<void> {
  const steps = stepsOf(form);
  for (const step of steps.slice(steps.indexOf(from))) {
    patch({ phase: 'creating', at: step, form, failure: undefined });
    try {
      patch(await call(step, form));
    } catch (err) {
      emit({ kind: 'ended', creation: failed(step, form, err) });
      return;
    }
    if (step === 'workspace') {
      fresh = new Set([...fresh, form.name]);
      emit({ kind: 'saved', name: form.name });
    }
  }
  emit({ kind: 'ended', creation: patch({ phase: 'done' }) });
}

export function startCreation(form: NewWorkspaceForm): void {
  if (current?.phase !== 'form') return;
  void run(form, 'folder');
}

/** From the failed step. remote: the account, the owner or the name as the user changed them. */
export function retryCreation(remote?: NewRemote): void {
  if (current?.phase !== 'failed' || current.form === undefined) return;
  void run(remote === undefined ? current.form : { ...current.form, remote }, current.at);
}

/** Tests only. */
export function resetNewWorkspace(): void {
  current = undefined;
  fresh = new Set();
  listeners.clear();
}
