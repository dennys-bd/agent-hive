import type { Express, Request, Response } from 'express';
import { type TrustMachine, uncoveredFolders } from './agents/copilot-trust.js';

// GET /settings/copilot-trust (#880): the saved workspaces' folders no trustedFolders entry of Copilot's config.json covers, read each time
// Settings opens. Unknown answers [] as covered does: the UI shows nothing for either. Read-only, as /settings/nested-repos.

const HTTP_SERVER_ERROR = 500;

export interface CopilotTrustRouteDeps {
  workspacePaths(): readonly string[]; // the saved config's, in its order; [] in setup mode
  machine(): TrustMachine; // the local one, whose COPILOT_HOME the workers inherit
}

export function registerCopilotTrustRoute(app: Express, deps: CopilotTrustRouteDeps): void {
  app.get('/settings/copilot-trust', async (_req: Request, res: Response) => {
    try {
      const uncovered = await uncoveredFolders(deps.machine(), deps.workspacePaths());
      res.json({ uncovered: uncovered ?? [] });
    } catch (err) {
      res.status(HTTP_SERVER_ERROR).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
