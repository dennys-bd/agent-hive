import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { Field } from '@/components/settings/JiraConnectForm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import type { ClickupConnectOutcome, ClickupLogin } from '@/hooks/use-clickup-teams';
import { t } from '@/i18n';
import type { ClickupTeamStatus } from '../../../types';
import { CLICKUP_KEYS, CLICKUP_REFUSAL_KEY, CLICKUP_REFUSAL_RECONNECT_KEY } from './clickup-keys';

/** Where ClickUp shows the token; the system browser opens it, as the other external links. */
export const CLICKUP_TOKENS_URL = 'https://app.clickup.com/settings/apps';

interface ClickupConnectFormProps {
  reconnecting?: Pick<ClickupTeamStatus, 'team' | 'teamName'>; // set: that workspace's login is replaced, its name shown read-only
  onSubmit(login: ClickupLogin): Promise<ClickupConnectOutcome>;
  onClose(): void;
}

// The link says open, not create: a new token would revoke the current one
const tokenHint = (isReconnect: boolean) => (
  <>
    {t(isReconnect ? 'settings.connections.clickup.tokenHintReconnect' : 'settings.connections.clickup.tokenHint')}
    <a href={CLICKUP_TOKENS_URL} target="_blank" rel="noreferrer" className="mt-1 block w-fit text-review">{t('settings.connections.clickup.tokenLink')}</a>
  </>
);

/** ClickUp's connect and reconnect form, inline in the card (#1243). Refusals show here, never as a toast; the token lives only in this state
 * and goes away with the form. */
export function ClickupConnectForm({ reconnecting, onSubmit, onClose }: ClickupConnectFormProps) {
  const id = useId();
  const isReconnect = reconnecting !== undefined;
  const [token, setToken] = useState('');
  const [isPending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<ClickupConnectOutcome>();
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);
  const refusal = outcome === undefined || outcome === 'connected' || outcome === 'failed' ? undefined : outcome;
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (isPending) return;
    setPending(true);
    setOutcome(undefined);
    const result = await onSubmit(reconnecting === undefined ? { token } : { token, team: reconnecting.team });
    if (!isMounted.current) return; // the user left this form meanwhile: onClose would close the one they opened again
    if (result === 'connected') return onClose(); // the listing reloaded; this form unmounts with its token
    setPending(false);
    setOutcome(result);
  };
  // Settings' own Escape, on document, skips a prevented key; a running connect would save with no form left to show it
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!isPending) onClose();
  };
  return (
    <form onSubmit={(e) => void submit(e)} onKeyDown={onKeyDown} className="flex flex-col gap-3 border-t px-5 py-4">
      <div className={`flex flex-col gap-3 ${isPending ? 'pointer-events-none opacity-60' : ''}`}>
        {isReconnect && <Field id={`${id}-team`} label={t('settings.connections.clickup.team')} hint={null}><Input id={`${id}-team`} value={reconnecting.teamName} readOnly /></Field>}
        <Field id={`${id}-token`} label={t(CLICKUP_KEYS.token)} hint={tokenHint(isReconnect)}>
          <Input
            id={`${id}-token`} type="password" autoComplete="off" autoFocus value={token} readOnly={isPending} placeholder={t('settings.connections.clickup.tokenPlaceholder')}
            aria-describedby={refusal === undefined ? `${id}-token-hint` : `${id}-token-hint ${id}-refusal`}
            aria-invalid={refusal === 'refused' || refusal === 'no-team' || undefined} onChange={(e) => setToken(e.target.value)}
          />
        </Field>
      </div>
      {refusal !== undefined && (
        <p id={`${id}-refusal`} role="alert" className="text-destructive text-xs [overflow-wrap:anywhere]">
          {t((isReconnect ? CLICKUP_REFUSAL_RECONNECT_KEY : CLICKUP_REFUSAL_KEY)[refusal], { team: reconnecting?.teamName ?? '' })}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={onClose}>{t(CLICKUP_KEYS.cancel)}</Button>
        <Button type="submit" size="sm" disabled={isPending}>
          {isPending ? <><Spinner /> {t('settings.connections.clickup.connecting')}</> : t(isReconnect ? CLICKUP_KEYS.reconnect : CLICKUP_KEYS.connect)}
        </Button>
      </div>
    </form>
  );
}
