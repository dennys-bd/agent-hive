import { refusalOf, type SelectedGithub } from '../github-account.js';
import { gitlabCredential } from '../credentials.js';
import { gitlabAccess } from '../gitlab/account.js';
import type { GitlabApi } from '../gitlab/api.js';
import { GITHUB_HOST, type GhToken } from '../github-token.js';
import type { Logger } from '../log.js';
import { gqlFor } from '../sources/github-gql.js';
import type { GithubAuth, Gql } from '../types.js';
import { httpRest, type RestGet } from './rest.js';
import { sourceOf } from './rows.js';

/** Who reads, and through what (#180): the rows' source, the REST transport and the refetch's GraphQL, all as one login. */
export interface ReadAccess { source: string; rest: RestGet; gql: Gql }

export interface AccessDeps {
  ghToken: GhToken | SelectedGithub; // #959: the account's selected login; gh's bare holder reads as gh's login
  log?: Logger; // gqlFor's debug lines
  fetch?: typeof fetch; // tests inject; default Node's
}

/** The read model's access (#180, #503, #959): the selected login's rows, REST and GraphQL, in cli and api alike. No login: undefined. */
export async function accessFor(auth: GithubAuth, deps: AccessDeps): Promise<ReadAccess | undefined> {
  const { ghToken, log, fetch } = deps;
  const login = await ghToken.login();
  if (login === '') return undefined;
  const rest = httpRest({ token: ghToken.token, onUnauthorized: ghToken.invalidate, refusal: refusalOf(ghToken), fetch });
  return { source: sourceOf(GITHUB_HOST, login), rest, gql: gqlFor(auth, { log, ghToken, fetch }) };
}

/** Whose rows a GitLab host's repositories are (#1055): its stored account's, under the source that names the host and the username; none
 * without an account. Shared by the round and the routes. */
export async function gitlabSourceOf(host: string, env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  const cred = await gitlabCredential(host, env);
  return cred === undefined ? undefined : sourceOf(host, cred.username);
}

/** What the GitLab round reads a host with (#1055): its account's rows and its client, whose token is read from the store at every call. */
export interface GitlabReadAccess { source: string; api: GitlabApi }

/** A host's GitLab read access (#1055), or undefined when it has no account. */
export async function gitlabReadAccess(host: string, env?: NodeJS.ProcessEnv): Promise<GitlabReadAccess | undefined> {
  const source = await gitlabSourceOf(host, env);
  const api = source === undefined ? undefined : await gitlabAccess(host, env);
  return source === undefined || api === undefined ? undefined : { source, api };
}
