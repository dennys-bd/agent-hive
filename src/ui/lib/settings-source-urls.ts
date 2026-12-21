// The settings form's read URLs (#180, #245, #822, #1249), out of settings-form.ts for its 400 lines; settings-form.ts re-exports them.
import type { GithubAuth } from '../../types.js';
import { clickupColumnsUrl, clickupFilterOptionsUrl, isClickupChosen } from './settings-clickup.js';
import type { SettingsDraft, SourceDraft } from './settings-form.js';
import { isJiraChosen, jiraColumnsUrl, jiraFilterOptionsUrl } from './settings-jira.js';

/** GET /settings/source-columns for one row (#180); undefined while it is not chosen (no owner, project or scope). */
export function sourceColumnsUrl(draft: Pick<SettingsDraft, 'auth'>, row: SourceDraft): string | undefined {
  if (row.type === 'jira') return isJiraChosen(row.jira) ? jiraColumnsUrl(row.jira) : undefined;
  if (row.type === 'clickup') return isClickupChosen(row.clickup) ? clickupColumnsUrl(row.clickup) : undefined;
  const owner = row.owner.trim();
  if (owner === '' || row.number === '') return undefined;
  return `/settings/source-columns?${new URLSearchParams({ type: 'github', owner, number: row.number, auth: draft.auth })}`;
}

/** GET /settings/projects for a row's owner and the transport; undefined without an owner. */
export function projectsUrl(auth: GithubAuth, row: Pick<SourceDraft, 'owner'>): string | undefined {
  const owner = row.owner.trim();
  return owner === '' ? undefined : `/settings/projects?${new URLSearchParams({ owner, auth })}`;
}

/** GET /settings/filter-options for a row (#245, #822, #1249); undefined while it is not chosen. */
export function filterOptionsUrl(draft: Pick<SettingsDraft, 'auth'>, row: SourceDraft): string | undefined {
  if (row.type === 'jira') return isJiraChosen(row.jira) ? jiraFilterOptionsUrl(row.jira) : undefined;
  if (row.type === 'clickup') return isClickupChosen(row.clickup) ? clickupFilterOptionsUrl(row.clickup) : undefined;
  const owner = row.owner.trim();
  if (owner === '' || row.number === '') return undefined;
  return `/settings/filter-options?${new URLSearchParams({ owner, number: row.number, auth: draft.auth })}`;
}
