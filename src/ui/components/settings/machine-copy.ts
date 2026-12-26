// The machines card's words (#1340): each machine's name and users, and each lack's name and hint.
import type { MachineBlock } from '@/components/settings/machine-rows';
import { currentLanguage, LOCALE, type MessageKey, t } from '@/i18n';
import { distroOf } from '@/lib/machines';
import { WINGET } from '../../../winget.js';
import { LOCAL_MACHINE, type MachineId, type MachineLack } from '../../../types.js';

const JOIN = ' · ';
const FORGE: Partial<Record<MachineLack['what'], string>> = { gh: 'GitHub', glab: 'GitLab' };
export const listOf = (names: readonly string[]): string => new Intl.ListFormat(LOCALE[currentLanguage()], { type: 'conjunction' }).format(names);

export const machineName = (id: MachineId): string => (id === LOCAL_MACHINE ? 'Windows' : distroOf(id));
/** Where, inside a sentence (#1350): on Windows, in Debian. */
export const placeOf = (id: MachineId): string => (id === LOCAL_MACHINE ? t('settings.install.place.windows') : t('settings.install.place.distro', { distro: distroOf(id) }));
export const placesOf = (ids: readonly MachineId[]): string => listOf(ids.map(placeOf));

export function usersOf({ id, workspaces, isDefault }: MachineBlock): string {
  if (id === LOCAL_MACHINE) return listOf([...workspaces, t('settings.machines.localTerminal')]);
  return [listOf(workspaces), ...(isDefault ? [t('settings.machines.defaultDistro')] : [])].join(JOIN);
}

export function toolName(what: MachineLack['what'], id: MachineId): string {
  if (what === 'node') return 'Node 24';
  return what === 'git' && id === LOCAL_MACHINE ? WINGET.git.name : what;
}

function loginHint(what: MachineLack['what'], distro: string): string {
  return what === 'gh' ? t('settings.machines.login.gh', { distro }) : t('settings.machines.login.agent', { agent: what, distro });
}

function neededHint(what: MachineLack['what'], { workspaces, versions }: MachineBlock): string {
  const old = what === 'node' ? versions.find((v) => v.name === 'node')?.version : undefined;
  return [t('settings.machines.needed', { workspaces: listOf(workspaces) }), ...(old === undefined ? [] : [t('settings.machines.nodeOld', { version: old })])].join(JOIN);
}

function installHint({ what, level }: MachineLack, block: MachineBlock): string {
  const { id, workspaces } = block;
  const isUsed = workspaces.length > 0;
  // the used git sentence goes on after the names, so they are joined by commas alone
  if (what === 'git' && id === LOCAL_MACHINE) return isUsed ? t('settings.machines.git.used', { workspaces: workspaces.join(', ') }) : t('settings.machines.git.unused');
  if (what === 'node' && level === 'optional') return t('settings.machines.nodeNpm'); // the Hive's own runs the helper (#1314)
  if (what === 'git' || what === 'node') return neededHint(what, block);
  const forge = FORGE[what];
  const of = (used: MessageKey, any: MessageKey, vars: Record<string, string>): string => (isUsed ? t(used, { ...vars, workspaces: listOf(workspaces) }) : t(any, vars));
  if (forge !== undefined) return of('settings.machines.prs.of', 'settings.machines.prs.any', { forge });
  if (level === 'blocking') return t('settings.machines.agent.needed', { workspaces: listOf(workspaces), agent: what });
  return of('settings.machines.agent.of', 'settings.machines.agent.any', { agent: what });
}

/** Why a lack matters, or how to log in; an optional one says so first. */
export function hintOf(lack: MachineLack, block: MachineBlock): string {
  const text = lack.kind === 'login' ? loginHint(lack.what, distroOf(block.id)) : installHint(lack, block);
  return lack.level === 'optional' ? `${t('settings.machines.optional')}${JOIN}${text}` : text;
}
