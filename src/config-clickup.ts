import { parseEpicKeys } from './config-epics.js';
import { ID, scopeKey } from './sources/clickup-queries.js';
import { scopeLevels, scopeOf } from './sources/clickup-scope.js';
import { parseSourceTaskProps } from './task-props.js';
import type { ClickupScopePath, ClickupSourceFields, FilterRule, SourceConfig, TaskFilter } from './types.js';

// A ClickUp source's keys in hive.config.json (#1247), out of config.ts as config-jira.ts is. The prefix is config.ts's CONFIG_FILE written
// out, and the filter parser comes by argument: config.ts calls this file, so importing it back would make the two import each other.
const FILE = 'hive.config.json';
// A criterion a ClickUp task cannot hold would never match, so it is refused when the file is read
const NOT_CLICKUP_CRITERIA: readonly FilterRule['field'][] = ['milestone', 'repository'];

const fail = (field: string, what: string): never => {
  throw new Error(`${FILE}: "${field}" ${what}`);
};
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const id = (value: unknown, field: string): string => (isId(value) ? value : fail(field, 'must be a ClickUp id'));

function folders(value: unknown, field: string): string[] {
  const ids: unknown[] = Array.isArray(value) ? value : [undefined];
  return ids.every(isId) && new Set(ids).size === ids.length ? [...ids] : fail(field, 'must be an array of distinct ClickUp ids, from the top Folder down');
}

function scopePath(value: unknown, field: string): ClickupScopePath {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(field, 'must be { "space": id, "folders": [ids], "list": id or absent }');
  const raw = value as Record<string, unknown>;
  return { space: id(raw.space, `${field}.space`), folders: folders(raw.folders, `${field}.folders`), ...(raw.list === undefined ? {} : { list: id(raw.list, `${field}.list`) }) };
}

// Any other scope's Lists are known to ClickUp alone, so resolveFields checks createList there
function createList(value: unknown, scope: ClickupScopePath, field: string): string {
  const list = id(value, field);
  return scope.list === undefined || scope.list === list ? list : fail(field, "must be the scope's own list");
}

function clickupFilter(filter: TaskFilter, field: string): TaskFilter {
  const i = filter.findIndex((rule) => NOT_CLICKUP_CRITERIA.includes(rule.field));
  return i === -1 ? filter : fail(`${field}[${i}].field`, `"${filter[i].field}" is not a criterion of a clickup source`);
}

/** Every key required but scope.list, none defaulted (#1247), each refusal naming its key. */
export function parseClickupSource(raw: Record<string, unknown>, field: string, workspaces: readonly string[], parseFilter: (raw: unknown, field: string) => TaskFilter): ClickupSourceFields {
  const team = id(raw.team, `${field}.team`);
  const scope = scopePath(raw.scope, `${field}.scope`);
  return {
    type: 'clickup', team, scope,
    createList: createList(raw.createList, scope, `${field}.createList`),
    filter: clickupFilter(parseFilter(raw.filter, `${field}.filter`), `${field}.filter`),
    taskProps: parseSourceTaskProps(raw.taskProps, `${field}.taskProps`, workspaces),
    ...parseEpicKeys(raw, field),
    subtasks: typeof raw.subtasks === 'boolean' ? raw.subtasks : fail(`${field}.subtasks`, 'must be a boolean'),
  };
}

/** Two sources of one team, one's scope inside the other's, would list the same tasks (#1247). The outer one's deepest level is looked for
 * anywhere in the inner's path, not as a prefix: a Folder moved after one of the two was saved leaves their paths different. */
export function refuseNestedScopes(sources: readonly SourceConfig[]): void {
  const scopes = sources.flatMap((s, i) => (s.type === 'clickup' ? [{ i, name: s.name, team: s.team, deepest: scopeKey(scopeOf(s.scope)), levels: scopeLevels(s.scope) }] : []));
  for (const inner of scopes) {
    const outer = scopes.find((o) => o.team === inner.team && o.deepest !== inner.deepest && inner.levels.includes(o.deepest));
    if (outer === undefined) continue;
    fail(`comb.sources[${inner.i}].scope`, `of ${inner.name} is inside the scope of ${outer.name}: both would list the same tasks. Give them the same scope, or two that do not overlap`);
  }
}
