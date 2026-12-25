// The PR poll after every source poll (#207), split by host (#1052): GitHub's open PRs in one gh query per machine (#1329), GitLab's MRs through
// each host's account, so no GitLab link is ever in a GitHub query. Neither read waits on the other's outcome, and each dispatches its own
// prStates. Out of server.ts, which is past 400 lines.
import { type GithubFor, groupByMachine } from './github-on.js';
import { type GitlabReadAccess, readMrActivity, readMrStates } from './gitlab/pr-states.js';
import type { Logger } from './log.js';
import { openPrUrls, type PrActivity, parsePrStates, prStatesQuery } from './pull-requests.js';
import { GITHUB_HOST, parsePrLink } from './repo-host.js';
import type { ServerFacts } from './server-facts.js';
import { closedPrsAwaited } from './stage-wait.js';
import type { Effect, Gql, HiveEvent, State } from './types.js';

export interface PrPollDeps {
  state(): State | undefined;
  github: GithubFor; // each GitHub PR's gh api graphql, on its machine (#1329)
  gitlab: GitlabReadAccess; // a host's client from its stored account, read at every poll, so a connect needs no restart
  dispatch(event: HiveEvent): Promise<Effect[]>;
  log: Pick<Logger, 'error'>;
  pollPrActivity: ServerFacts['pollPrActivity'];
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// One query for the GitHub PRs of one machine, one point at most; a failure is logged and each of them keeps its last known state
async function readStates(deps: PrPollDeps, gql: Gql, urls: string[]): Promise<void> {
  const query = prStatesQuery(urls);
  if (query === undefined) return;
  try {
    const states = parsePrStates(urls, await gql(query));
    if (states.length > 0) await deps.dispatch({ type: 'prStates', states });
  } catch (err) {
    deps.log.error(`pr states: ${errorMessage(err)}`);
  }
}

// The machines side by side (#1329), so a distro that is down holds no other's PRs; with every PR on one machine it is one query
const readGithub = async (deps: PrPollDeps, urls: string[]): Promise<void> => {
  await Promise.all(groupByMachine(urls, (url) => deps.github(url)).map(([client, group]) => readStates(deps, client.gql, group)));
};

// Each MR's state, then the commits of the ones in `open` apart, so a failed commits read costs no state. Answers the commits for the fact log
async function readGitlab(deps: PrPollDeps, urls: string[], open: readonly string[]): Promise<PrActivity[]> {
  if (urls.length === 0) return [];
  try {
    const states = await readMrStates(urls, deps.gitlab);
    for (const line of states.failures) deps.log.error(`pr states gitlab ${line}`);
    if (states.reads.length > 0) await deps.dispatch({ type: 'prStates', states: states.reads });
    const activity = await readMrActivity(states.reads.filter((read) => open.includes(read.url)), deps.gitlab);
    for (const line of activity.failures) deps.log.error(`pr activity gitlab ${line}`);
    return activity.reads;
  } catch (err) {
    deps.log.error(`pr states gitlab: ${errorMessage(err)}`); // the store unreadable: every MR keeps its state
    return [];
  }
}

const isGithub = (url: string): boolean => parsePrLink(url)?.host === GITHUB_HOST;

/** Every open PR's state and times, GitHub's and GitLab's apart (#207, #742, #1052), and those of the closed PRs a wait's merge may still come
 * from (#1182), in a query of their own, so one GitHub refuses costs the open ones nothing; then the activity of the open ones of both hosts
 * in one fact-log write. */
export async function pollPrStates(deps: PrPollDeps): Promise<void> {
  const state = deps.state();
  const open = openPrUrls(state?.activityRecords ?? []);
  const closed = state === undefined ? [] : closedPrsAwaited(state).filter((url) => !open.includes(url));
  const mrUrls = [...open, ...closed].filter((url) => !isGithub(url));
  const [mrs] = await Promise.all([readGitlab(deps, mrUrls, open), readGithub(deps, open.filter(isGithub)), readGithub(deps, closed.filter(isGithub))]);
  await deps.pollPrActivity(deps.state(), open.filter(isGithub), deps.github, mrs, open);
}
