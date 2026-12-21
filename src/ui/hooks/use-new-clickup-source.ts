import { useState } from 'react';
import { useClickupScopes } from '@/hooks/use-clickup-scopes';
import {
  type ClickupDraft, EMPTY_CLICKUP, isClickupComplete, NEW_SCOPE_ROW, type ScopedRow, type ScopeRefusal, scopeRefusal, treeKey, withScope,
} from '@/lib/settings-clickup';
import type { ClickupScopeEntry } from '../../types';

export interface NewClickupSource {
  clickup: ClickupDraft; refusal?: ScopeRefusal;
  isReady: boolean; // every key set and no refusal: adicionar source may add it
  pickTeam(team: string): void; pickScope(entry: ClickupScopeEntry): void; setCreateList(createList: string): void; reset(): void;
}

/** The dialog's ClickUp side (#1249), as useNewJiraSource is Jira's: the draft as picked, and its refusal against the sources already there. */
export function useNewClickupSource(scoped: readonly ScopedRow[]): NewClickupSource {
  const store = useClickupScopes();
  const [clickup, setClickup] = useState<ClickupDraft>(EMPTY_CLICKUP);
  const refusal = clickup.scope.space === ''
    ? undefined
    : scopeRefusal({ id: NEW_SCOPE_ROW, name: '', team: clickup.team, scope: clickup.scope }, scoped, store.spaces, store.trees);
  return {
    clickup, refusal, isReady: isClickupComplete(clickup) && refusal === undefined,
    pickTeam: (team) => setClickup({ ...EMPTY_CLICKUP, team }), // another team's scope means nothing here
    pickScope: (entry) => setClickup((c) => withScope(c, entry, store.trees[treeKey(c.team, entry.path.space)] ?? [])),
    setCreateList: (createList) => setClickup((c) => ({ ...c, createList })),
    reset: () => setClickup(EMPTY_CLICKUP),
  };
}
