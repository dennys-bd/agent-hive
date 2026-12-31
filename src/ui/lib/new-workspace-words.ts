// What a new workspace's refusals say (#1400). `code` is monospaced and [text] is a link, as components/new-workspace/Rich.tsx draws them.
import type { NewRemote, NewWorkspaceProblem } from '../../new-workspace-types.js';
import { hostName } from '../../repo-host.js';
import { LOCAL_MACHINE, type MachineId } from '../../types.js';
import type { PlaceProblem } from '../../workspace-place.js';
import { t } from '../i18n.js';
import { distroOf, nodeProblem } from './machines.js';
import type { HostFailure } from './new-workspace.js';
import { isMac, isWindows } from './shortcut-bindings.js';

const code = (text: string): string => `\`${text}\``;
const kindOf = (id: MachineId): 'local' | 'windows' | 'distro' => (id !== LOCAL_MACHINE ? 'distro' : isWindows() ? 'windows' : 'local');
export const onMachine = (id: MachineId): string => t(`newWorkspace.on.${kindOf(id)}`, { distro: distroOf(id) });
export const ofMachine = (id: MachineId): string => t(`newWorkspace.of.${kindOf(id)}`, { distro: distroOf(id) });
export const placeExample = (): string => code(isWindows() ? 'C:\\dev' : '~/Workspace');

function machineLine(reason: string, id: MachineId): string {
  const distro = distroOf(id);
  if (reason === 'stopped') return t('newWorkspace.error.distroStopped', { distro, command: code(`wsl -d ${distro}`) });
  const node = nodeProblem(reason, distro);
  return node === undefined ? t('settings.workspaces.machineMissing', { distro }) : t(node.key, node.vars);
}

function placeLine(problem: PlaceProblem): string {
  if (problem.code === 'no_folder') return t('newWorkspace.noParent', { example: placeExample() });
  if (problem.code === 'unknown_distro') return t('settings.workspaces.place.unknown_distro', { distro: problem.distro, installed: problem.installed.join(', ') });
  return t(`settings.workspaces.place.${problem.code}`);
}

function gitLine(id: MachineId): string {
  if (kindOf(id) === 'windows') return t('newWorkspace.error.noGitWindows'); // the line adds the page's link
  const command = id === LOCAL_MACHINE && isMac() ? 'xcode-select --install' : 'sudo apt install -y git';
  return t('newWorkspace.error.noGit', { machine: onMachine(id), command: code(command) });
}

export function problemLine(problem: NewWorkspaceProblem, { machine, folder }: { machine: MachineId; folder: string }): string {
  switch (problem.code) {
    case 'name_format': return t('newWorkspace.error.nameFormat');
    case 'name_used': return t('newWorkspace.error.nameUsed');
    case 'folder_used': return t('newWorkspace.error.folderUsed', { name: problem.workspace });
    case 'not_empty': return t('newWorkspace.error.notEmpty');
    case 'relative': return t('newWorkspace.error.relative', { example: placeExample() });
    case 'denied': return t('newWorkspace.error.denied', { folder: code(folder) });
    case 'no_git': return gitLine(machine);
    case 'no_identity': return t('newWorkspace.error.noIdentity', { machine: ofMachine(machine), name: code('git config --global user.name'), email: code('user.email') });
    case 'place': return placeLine(problem.problem);
    case 'machine': return machineLine(problem.reason, machine);
  }
}

export function causeOf(failure: HostFailure, { account, owner, repository }: NewRemote): string {
  const host = hostName(account.host);
  switch (failure.code) {
    case 'permission': return t('newWorkspace.refused.permission', { host, account: account.login, owner });
    case 'taken': return t('newWorkspace.refused.taken', { host, repo: `${owner}/${repository}` });
    case 'silent': return t('newWorkspace.refused.silent', { host });
    case 'account_gone': return t('newWorkspace.refused.accountGone', { account: account.login });
    case 'refused': return t('newWorkspace.refused.other', { host, words: failure.words });
    case 'error': return failure.words;
  }
}

/** Why step 3 stopped, and what to do: only a host that did not answer is worth the same request again. */
export function remoteFailureText(failure: HostFailure, remote: NewRemote): string {
  const isSame = failure.code === 'silent' || failure.code === 'error';
  return `${causeOf(failure, remote)} ${t(isSame ? 'newWorkspace.refused.retry' : 'newWorkspace.refused.next')}`;
}

export function pushFailureText(failure: HostFailure, remote: NewRemote): string {
  const host = hostName(remote.account.host);
  if (failure.code === 'silent') return t('newWorkspace.pushFailed', { host });
  return failure.code === 'refused' ? t('newWorkspace.pushRefused', { host, words: failure.words }) : causeOf(failure, remote);
}
