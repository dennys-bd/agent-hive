import type { ReactNode } from 'react';
import { ClickupScopesContext, useClickupScopesStore } from '@/hooks/use-clickup-scopes';

/** A store of its own for the components that read ClickUp's Spaces and trees (#1249); Settings provides its own store instead. */
export function ClickupScopesProvider({ children }: { children: ReactNode }) {
  return <ClickupScopesContext.Provider value={useClickupScopesStore()}>{children}</ClickupScopesContext.Provider>;
}
