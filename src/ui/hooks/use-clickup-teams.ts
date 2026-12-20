import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '@/lib/toast';
import { CLICKUP_CONNECT_ERRORS, type ClickupConnectError, type ClickupTeamStatus } from '../../types';
import { t } from '@/i18n';
import { getJson, postJson, sendJson } from '@/lib/api';

const TEAMS = '/settings/clickup/teams';

export interface ClickupLogin { token: string; team?: string } // team: the one being reconnected; absent, every team the token reaches is connected
/** connected: the listing was reloaded; a refusal code: shown inline, no toast; failed: the toast was shown. Every one but connected keeps the form open. */
export type ClickupConnectOutcome = 'connected' | 'failed' | ClickupConnectError;
export interface ClickupTeams {
  teams: ClickupTeamStatus[] | undefined; // undefined until the first answer
  connect(login: ClickupLogin): Promise<ClickupConnectOutcome>;
  disconnect(team: string): Promise<void>;
}

const isConnectError = (value: unknown): value is ClickupConnectError => (CLICKUP_CONNECT_ERRORS as readonly unknown[]).includes(value);
const failed = (): void => { toast.error(t('settings.connections.clickup.failed')); };

// A refusal's code is the 400's body.error (parseJson keeps the body on the error); anything else is no refusal of ClickUp's
const outcomeOf = (err: unknown): ClickupConnectOutcome => {
  const code = (err as { body?: { error?: unknown } } | null)?.body?.error;
  if (isConnectError(code)) return code;
  failed();
  return 'failed';
};

/** GET /settings/clickup/teams when its reader mounts and after every connect or disconnect (#1243). No polling: nothing changes on its own. */
export function useClickupTeams(): ClickupTeams {
  const [teams, setTeams] = useState<ClickupTeamStatus[]>();
  const latest = useRef(0); // overlapping reloads can answer out of order: only the newest one's answer is shown
  const reload = useCallback(async (): Promise<void> => {
    const n = ++latest.current;
    try {
      const answer = await getJson<unknown>(TEAMS);
      if (n !== latest.current) return;
      setTeams(Array.isArray(answer) ? (answer as ClickupTeamStatus[]) : []); // the server's array, else nothing to show
    } catch {
      failed();
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const connect = async (login: ClickupLogin): Promise<ClickupConnectOutcome> => {
    try {
      await postJson<ClickupTeamStatus[]>(TEAMS, login);
    } catch (err) {
      return outcomeOf(err);
    }
    await reload();
    return 'connected';
  };
  const disconnect = async (team: string): Promise<void> => {
    try {
      await sendJson<unknown>('DELETE', `${TEAMS}/${encodeURIComponent(team)}`);
    } catch {
      failed();
    }
    await reload();
  };
  return { teams, connect, disconnect };
}
