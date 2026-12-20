// A ClickUp source's own keys in the settings form (#1247). Nothing edits them before 3.4: they are carried whole, so a save writes them back
// as they were. Pure, so node:test checks it.
import type { ClickupSourceFields } from '../../types.js';

export type ClickupDraft = Pick<ClickupSourceFields, 'team' | 'scope' | 'createList' | 'subtasks'>;

export const clickupDraft = ({ team, scope, createList, subtasks }: ClickupSourceFields): ClickupDraft => ({ team, scope, createList, subtasks });
