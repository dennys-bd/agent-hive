import { useState } from 'react';
import { type LateRead, useLateRead } from '@/hooks/use-late-read';
import { GITHUB_HOST, remoteRepository } from '../../repo-host';
import type { NewRemote, RemoteAccount, RemoteAccounts, RemoteOwner, RemoteTool } from '../../new-workspace-types';
import { REPOSITORY_NAME } from '../../new-workspace-types';
import type { MachineId } from '../../types';

const PAUSE_MS = 400; // typing, before the host is asked about the name

/** What the user chose. repository: absent while it follows the workspace's name; owner: absent for the account itself. */
export interface RemoteDraft { isOn: boolean; account?: RemoteAccount; owner?: string; repository?: string; isPrivate: boolean }
export interface NewRemoteForm {
  isOn: boolean; accounts: LateRead<RemoteAccounts>; usable: readonly RemoteAccount[]; account?: RemoteAccount;
  owners: readonly RemoteOwner[]; ownersRead: LateRead<{ owners: RemoteOwner[] }>; owner: string; repository: string; isPrivate: boolean;
  isNameBad: boolean; isTaken: boolean; remote?: NewRemote; isBlocked: boolean;
  change(patch: Partial<RemoteDraft>): void;
}

export const toolOf = ({ host }: { host: string }): RemoteTool => (host === GITHUB_HOST ? 'gh' : 'glab');
export const accountKey = ({ host, login, from }: RemoteAccount): string => `${from} ${host}/${login}`;

// The server's own rule: the owner and the name read back as themselves from the address they make
const isRepository = ({ host }: RemoteAccount, owner: string, name: string): boolean =>
  REPOSITORY_NAME.test(name) && remoteRepository(`https://${host}/${owner}/${name}.git`, [host])?.repository === `${owner}/${name}`;

function draftOf(initial: NewRemote | undefined, name: string): RemoteDraft {
  if (initial === undefined) return { isOn: false, isPrivate: true };
  const { account, owner, repository, isPrivate } = initial;
  return { isOn: true, account, owner, isPrivate, ...(repository === name ? {} : { repository }) };
}

interface Args { initial?: NewRemote; name: string; machine: MachineId; isRetry?: boolean }
/** The remote's part of the dialog (#1400): its values and its three reads. isRetry: the creation already tried this repository, which may be
 *  its own half made one, so the host is not asked about the name and the server decides. */
export function useNewRemote({ initial, name, machine, isRetry = false }: Args): NewRemoteForm {
  const [draft, setDraft] = useState(() => draftOf(initial, name));
  const { isOn, isPrivate, repository = name } = draft;
  const accounts = useLateRead<RemoteAccounts>(isOn ? `/new-workspace/accounts?${new URLSearchParams({ machine })}` : undefined);
  const usable = (accounts.data?.accounts ?? []).filter((each) => !accounts.data?.missing.includes(toolOf(each)));
  const account = usable.find((each) => draft.account !== undefined && accountKey(each) === accountKey(draft.account)) ?? usable[0];
  // an owner belongs to the account it was chosen under: another machine or a new read may put a different one in its place
  const isDraftAccount = draft.account !== undefined && account !== undefined && accountKey(account) === accountKey(draft.account);
  const owner = (isDraftAccount ? draft.owner : undefined) ?? account?.login ?? '';
  const asAccount = account && { machine, ...account };
  const ownersRead = useLateRead<{ owners: RemoteOwner[] }>(asAccount && `/new-workspace/owners?${new URLSearchParams(asAccount)}`);
  const isValid = account !== undefined && isRepository(account, owner, repository);
  const query = account === undefined ? undefined : new URLSearchParams({ machine, ...account, owner, name: repository });
  const taken = useLateRead<{ isTaken: boolean }>(isValid && !isRetry ? `/new-workspace/repository?${query}` : undefined, PAUSE_MS);
  const isTaken = taken.data?.isTaken === true;
  const remote = isOn && account !== undefined && isValid ? { account, owner, repository, isPrivate } : undefined;
  return {
    isOn, accounts, usable, account, owner, repository, isPrivate, ownersRead, isTaken, remote,
    owners: ownersRead.data?.owners ?? (account === undefined ? [] : [{ path: account.login, kind: 'personal' }]),
    isNameBad: account !== undefined && repository !== '' && !isValid, isBlocked: isOn && (remote === undefined || isTaken),
    // another account cannot create under the last one's owner; a chosen owner keeps the account it was chosen under
    change: (patch) => setDraft((last) => ({ ...last, ...(patch.account === undefined ? {} : { owner: undefined }), ...(patch.owner === undefined ? {} : { account }), ...patch })),
  };
}
