// What the two files of a proposal's items share (#1406): src/proposal-items.ts imports src/proposal-shared.ts, so neither may hold it.
import { z } from 'zod';
import type { ConfigProblem } from './reason.js';
import type { AffectedWorkspace, Config, ProposalItems, ProposalKind, ProposedItemOf } from './types.js';

const REASON_MAX = 500;

export const NOT_BLANK = 'must not be blank';
export const word = z.string().trim().min(1, NOT_BLANK);
const line = word.max(REASON_MAX);
export const reason = z.strictObject({ text: line, source: z.union([z.literal('session'), z.strictObject({ file: line })]) });

/** What the store adds to every item. */
export const KEPT = { id: z.string().min(1), applied: z.boolean() };

export interface ItemFunctions<K extends ProposalKind> {
  /** The workspace's own value, or the keys the item names of a Hive-wide one; undefined when there is none. */
  today(config: Config, workspace: string, item: ProposedItemOf<K>): ProposalItems[K]['value'] | undefined;
  /** A problem: the item's target is gone or taken, which no check of the whole config would find. */
  apply(config: Config, workspace: string, item: ProposedItemOf<K>): Config | ConfigProblem;
  /** The other workspaces the item changes. */
  affects(config: Config, workspace: string, item: ProposedItemOf<K>): AffectedWorkspace[];
}

export const onlyHere = (): AffectedWorkspace[] => [];
