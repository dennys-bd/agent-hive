// What the page and the server say to each other about a new empty workspace (#1400). No Node import, so the page may load it; apart from
// types.ts, which workspace-place.ts imports: PlaceProblem there would close a cycle.
import type { MachineId } from './types.js';
import type { PlaceProblem } from './workspace-place.js';

export const NEW_WORKSPACE_BRANCH = 'main';
/** A repository's name on either host: no `/`, which would name another owner. */
export const REPOSITORY_NAME = /^(?!.*\.git$)[A-Za-z0-9._-]+$/; // a trailing .git reads as the address's own

/** Where a new workspace goes, as the dialog sends it. machine: as SettingsWorkspace's. */
export interface NewWorkspacePlace { name: string; parent: string; machine?: MachineId }

export type NewWorkspaceProblem =
  | { code: 'name_format' | 'name_used' | 'relative' | 'not_empty' | 'denied' | 'no_git' | 'no_identity' }
  | { code: 'folder_used'; workspace: string }
  | { code: 'place'; problem: PlaceProblem }
  | { code: 'machine'; reason: string }; // stopped, or any other reason a machine is unavailable for

/** GET /new-workspace/check. path and machine: absent when the place itself is refused; path too when it cannot be told yet. */
export interface NewWorkspaceCheck { path?: string; machine?: MachineId; isExistingFolder: boolean; problems: NewWorkspaceProblem[] }

/** An account a repository can be created with. from: 'hive' = stored, 'machine' = gh's or glab's own login there. */
export interface RemoteAccount { host: string; login: string; from: 'hive' | 'machine' }
export type RemoteTool = 'gh' | 'glab';
/** missing: the tools the machine lacks; unread: the ones whose login could not be read. */
export interface RemoteAccounts { accounts: RemoteAccount[]; missing: RemoteTool[]; unread: RemoteTool[] }
export interface RemoteOwner { path: string; kind: 'personal' | 'organization' | 'group' | 'subgroup' }

export interface NewRemote { account: RemoteAccount; owner: string; repository: string; isPrivate: boolean }
export type RemoteFailure =
  | { code: 'permission' | 'taken' | 'silent' | 'account_gone' }
  | { code: 'refused'; words: string };
