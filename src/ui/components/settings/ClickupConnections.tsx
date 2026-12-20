import { useEffect, useId, useRef, useState } from 'react';
import { DialogBase } from '@/components/DialogBase';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { ClickupTeams } from '@/hooks/use-clickup-teams';
import { t } from '@/i18n';
import type { ClickupTeamStatus } from '../../../types';
import { ClickupConnectForm } from './ClickupConnectForm';
import { CLICKUP_KEYS, CLICKUP_STATE_KEY } from './clickup-keys';

// connected is plain muted, refused is the one failure; no-access and unreachable keep a login that may still work, so they take `waiting`
const STATE_TONE: Record<ClickupTeamStatus['state'], string> = {
  connected: 'text-muted-foreground', refused: 'text-destructive', 'no-access': 'text-waiting', unreachable: 'text-waiting',
};

// Two names the user chose and the state: it wraps, never truncates, and only the state takes the tone
function StatusLine({ id, status: { teamName, name, state } }: { id: string; status: ClickupTeamStatus }) {
  const isLoginKept = state === 'no-access' || state === 'unreachable';
  return (
    <span id={id} className="min-w-0 flex-1 text-muted-foreground text-xs [overflow-wrap:anywhere]">
      {state === 'connected' ? teamName : `${teamName} · ${name}`}{' · '}
      <span className={STATE_TONE[state]}>{t(CLICKUP_STATE_KEY[state], { name })}</span>
      {isLoginKept && ` · ${t('settings.connections.clickup.loginKept')}`}
    </span>
  );
}

interface TeamRowProps { status: ClickupTeamStatus; isFocused: boolean /* its reconnect form just closed */; onReconnect(): void; onDisconnect(): void }

function TeamRow({ status, isFocused, onReconnect, onDisconnect }: TeamRowProps) {
  const lineId = useId(); // the rows' buttons share their labels: the line tells them apart
  const reconnectRef = useRef<HTMLButtonElement>(null);
  // Only a free focus: a connect can end while the user already types in another form
  useEffect(() => {
    const isFree = document.activeElement === null || document.activeElement === document.body;
    if (isFocused && isFree) reconnectRef.current?.focus();
  }, [isFocused]);
  return (
    <div data-testid="clickup-team" className="grid grid-cols-[10rem_minmax(0,1fr)_auto] items-center gap-4 border-t px-5 py-3">
      <span className="font-medium text-sm">{t('settings.connections.clickup')}</span>
      <div className="flex min-w-0 items-center gap-3">
        <Badge variant="secondary">{t('settings.connections.clickup.badge')}</Badge>
        <StatusLine id={lineId} status={status} />
      </div>
      <div className="flex items-center gap-1">
        <Button ref={reconnectRef} type="button" variant="ghost" size="sm" aria-describedby={lineId} onClick={onReconnect}>{t(CLICKUP_KEYS.reconnect)}</Button>
        <Button type="button" variant="ghost" size="sm" aria-describedby={lineId} onClick={onDisconnect}>{t(CLICKUP_KEYS.disconnect)}</Button>
      </div>
    </div>
  );
}

/** The ClickUp part of Settings › connections (#1243): one row per ClickUp workspace, a reconnect form in place of its row, and a dialog before
 * a disconnect. The new-connection form is the card's, after every row. */
export function ClickupConnections({ clickup }: { clickup: ClickupTeams }) {
  const [reconnecting, setReconnecting] = useState<string>();
  const [returnTo, setReturnTo] = useState<string>(); // the row whose form closed takes the focus back as it mounts
  const [leaving, setLeaving] = useState<ClickupTeamStatus>();
  // Only its own form: a connect that ends after another row's form opened must not close that one
  const closeReconnect = (team: string): void => {
    setReturnTo(team);
    setReconnecting((open) => (open === team ? undefined : open));
  };
  const openReconnect = (team: string): void => {
    setReturnTo(undefined); // else the row this replaces, mounting after the new form, would take the focus from its token
    setReconnecting(team);
  };
  const askDisconnect = (status: ClickupTeamStatus): void => {
    setReturnTo(undefined);
    setLeaving(status);
  };
  return (
    <>
      {(clickup.teams ?? []).map((status) => status.team === reconnecting
        ? <ClickupConnectForm key={status.team} reconnecting={status} onSubmit={clickup.connect} onClose={() => closeReconnect(status.team)} />
        : <TeamRow key={status.team} status={status} isFocused={status.team === returnTo} onReconnect={() => openReconnect(status.team)} onDisconnect={() => askDisconnect(status)} />)}
      {leaving !== undefined && (
        <DialogBase
          open onOpenChange={(open) => { if (!open) setLeaving(undefined); }} title={t('settings.connections.clickup.offTitle', { team: leaving.teamName })}
          primary={{ label: t(CLICKUP_KEYS.disconnect), onConfirm: () => clickup.disconnect(leaving.team) }}
        >
          <p className="text-muted-foreground text-sm">{t('settings.connections.clickup.offMessage')}</p>
        </DialogBase>
      )}
    </>
  );
}
