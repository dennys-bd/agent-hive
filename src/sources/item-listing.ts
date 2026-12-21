import { STATUS } from '../field-values.js';
import type { JsonValue, SourceItemValue, StoredSourceItem } from '../read-model/source-items.js';
import { matchTaskProps } from '../task-props.js';
import type { Item, ItemFacets, SourceTaskProps } from '../types.js';

// How every tracker's stored row is read into a task (#1247): Jira's and ClickUp's differ in the url, the tree and the links, never in these

/** What the mapping reads of a stored item: its row and its values, as the store and the sync's mapping both answer them. */
export type StoredRow = Pick<StoredSourceItem, 'item' | 'values'>;

export const textOf = (value: JsonValue | undefined): string => (typeof value === 'string' ? value : '');
export const textsOf = (value: JsonValue | undefined): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

// One entry per field in its stored order, a multi-valued one joined as the view shows it; Status is the column, never a facet
function fieldsOf(values: readonly SourceItemValue[]): Record<string, string> {
  const shown = values.filter((v) => v.field !== STATUS);
  const names = [...new Set(shown.map((v) => v.field))];
  return Object.fromEntries(names.map((name) => [name, shown.filter((v) => v.field === name).map((v) => v.value).join(', ')]));
}

export const facetsOf = ({ item, values }: StoredRow): ItemFacets =>
  ({ assignees: textsOf(item.data.assignees), labels: textsOf(item.data.labels), fields: fieldsOf(values) });

/** Each stored field by name, as a project row shows it (#756): one value as itself, a number as a number, several joined; Status is the
 * row's status. Shared by every tracker's row (#1253). */
export function rowFieldsOf(values: readonly SourceItemValue[]): Record<string, string | number> {
  const shown = values.filter((v) => v.field !== STATUS);
  return Object.fromEntries([...new Set(shown.map((v) => v.field))].map((name) => {
    const own = shown.filter((v) => v.field === name);
    return [name, own.length === 1 && own[0].kind === 'number' ? Number(own[0].value) : own.map((v) => v.value).join(', ')];
  }));
}

/** What a task-properties rule reads of a stored item (#820), as GitHub's itemReader: title, each label, the assignees' names, else the
 * stored values of the field with that name. */
export function issueReader({ item, values }: StoredRow): (field: string) => string[] {
  return (field) => {
    if (field === 'title') return [textOf(item.data.title)];
    if (field === 'labels') return textsOf(item.data.labels);
    if (field === 'assignee') return textsOf(item.data.assignees);
    return values.filter((v) => v.field === field).map((v) => v.value);
  };
}

/** The item with its source's task properties (#688): the hint only from a rule, auto and entry resolved whole (never ??: a rule's null entry
 * is a value). */
export function withTaskProps(item: Item, stored: StoredRow, { defaults, rules }: SourceTaskProps): Item {
  const { workspace, auto, entry } = matchTaskProps(rules, issueReader(stored));
  return { ...item, ...(workspace === undefined ? {} : { workspaceHint: workspace }), autoOnEntry: auto ?? defaults.auto, entry: entry === undefined ? defaults.entry : entry };
}
