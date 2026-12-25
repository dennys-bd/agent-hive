import { parseEpicKeys } from './config-epics.js';
import { BARE_HOST } from './sources/jira-fetch.js';
import { PROJECT_KEY } from './sources/jira-queries.js';
import { parseSourceTaskProps } from './task-props.js';
import type { FilterRule, JiraTree, SourceFields, TaskFilter } from './types.js';
import { type ConfigProblemName, failField } from './reason.js';

// A Jira source's keys in hive.config.json (#820), out of config.ts, which is over 400 lines. The filter parser comes by argument: config.ts calls this file, so importing it back would make the two import each other.
// A source filter belongs to one type: a criterion an issue cannot hold would never match, so it is refused when the file is read
const NOT_JIRA_CRITERIA: readonly FilterRule['field'][] = ['milestone', 'repository'];

export type JiraSourceFields = Extract<SourceFields, { type: 'jira' }>;

const matching = (value: unknown, rule: RegExp, field: string, name: ConfigProblemName): string => (typeof value === 'string' && rule.test(value) ? value : failField(field, name));
const text = (value: unknown, field: string): string => (typeof value === 'string' && value.trim() !== '' ? value : failField(field, 'nonEmptyString'));

function tree(value: unknown, field: string): JiraTree {
  const t = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return typeof t.epics === 'boolean' && typeof t.subtasks === 'boolean' ? { epics: t.epics, subtasks: t.subtasks } : failField(field, 'jiraTree');
}

function linkTypes(value: unknown, field: string): string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string' && v.trim() !== '') ? [...(value as string[])] : failField(field, 'arrayOfNonEmptyStrings');
}

function jiraFilter(filter: TaskFilter, field: string): TaskFilter {
  const i = filter.findIndex((rule) => NOT_JIRA_CRITERIA.includes(rule.field));
  return i === -1 ? filter : failField(`${field}[${i}].field`, 'notCriterion', { criterion: filter[i].field, source: 'jira' });
}

/** Every key required, none defaulted (#820), each refusal naming its key, in the member's order: the object literal evaluates left to right. */
export function parseJiraSource(raw: Record<string, unknown>, field: string, workspaces: readonly string[], parseFilter: (raw: unknown, field: string) => TaskFilter): JiraSourceFields {
  return {
    type: 'jira',
    site: matching(raw.site, BARE_HOST, `${field}.site`, 'bareHost'),
    project: matching(raw.project, PROJECT_KEY, `${field}.project`, 'jiraProject'),
    filter: jiraFilter(parseFilter(raw.filter, `${field}.filter`), `${field}.filter`),
    taskProps: parseSourceTaskProps(raw.taskProps, `${field}.taskProps`, workspaces),
    ...parseEpicKeys(raw, field),
    tree: tree(raw.tree, `${field}.tree`),
    blockingLinkTypes: linkTypes(raw.blockingLinkTypes, `${field}.blockingLinkTypes`),
    issueType: text(raw.issueType, `${field}.issueType`),
    subtaskType: text(raw.subtaskType, `${field}.subtaskType`),
    doneStatus: text(raw.doneStatus, `${field}.doneStatus`),
  };
}
