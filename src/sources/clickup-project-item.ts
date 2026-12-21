import type { ProjectItem, SourceItem } from '../types.js';
import { rowFieldsOf, type StoredRow } from './item-listing.js';

/** A stored ClickUp task as a project row (#1253): a field write's `row` now, and the project view's (#1254). entry is taskOf's answer for the
 * same row. No pull requests; the project view adds the parent, which needs the whole listing to name it by its shown id. */
export function clickupProjectItem(stored: StoredRow, entry: SourceItem, out?: ProjectItem['out']): ProjectItem {
  const { item, column } = entry;
  const { labels, assignees } = item.facets ?? { labels: [], assignees: [] }; // taskOf always sets them
  return {
    itemId: item.itemId, id: item.id, title: item.title, body: item.body, url: item.url,
    ...(column === '' ? {} : { status: column }), labels, assignees,
    ...(item.workspaceHint === undefined ? {} : { workspaceHint: item.workspaceHint }),
    fields: rowFieldsOf(stored.values), pullRequests: [],
    ...(out === undefined ? {} : { out }),
    ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }), updatedAt: stored.item.updatedAt,
  };
}
