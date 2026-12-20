import { type Ref, useEffect, useRef, useState } from 'react';
import { ClickupConnectForm } from '@/components/settings/ClickupConnectForm';
import { ClickupConnections } from '@/components/settings/ClickupConnections';
import { JiraConnectForm } from '@/components/settings/JiraConnectForm';
import { JiraConnections } from '@/components/settings/JiraConnections';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useClickupTeams } from '@/hooks/use-clickup-teams';
import { useJiraSites } from '@/hooks/use-jira-sites';
import { type MessageKey, t } from '@/i18n';
import { settingAnchor } from '@/lib/settings-search';
import type { GithubAuth, GithubAuthStatus } from '../../../types';

export interface GithubRowProps { auth: GithubAuth; github?: GithubAuthStatus; sourceNames: string[]; onConnect(): void; onAuthChange(auth: GithubAuth): void; onOpenQuota(): void }

// The status half of the row's one line (#524): gh CLI is detected, the Hive login is pending, connected as @login or not yet.
function statusText(auth: GithubAuth, github?: GithubAuthStatus): string {
  if (auth === 'cli') return t('settings.connections.detected');
  if (github?.pending) return t('settings.auth.pending', { url: github.pending.verificationUri });
  return github?.connected ? t('settings.auth.connected', { login: github.login ?? '' }) : t('settings.auth.disconnected');
}

function GithubActions({ auth, github, onConnect, onAuthChange }: Omit<GithubRowProps, 'sourceNames' | 'onOpenQuota'>) {
  const action = (label: string, onClick: () => void) => <Button type="button" variant="ghost" size="sm" onClick={onClick}>{label}</Button>;
  if (auth === 'cli') return action(t('settings.connections.signIn'), () => onAuthChange('api'));
  return (
    <div className="flex items-center gap-1">
      {!github?.pending && action(t(github?.connected ? 'settings.auth.reconnect' : 'settings.auth.connect'), onConnect)}
      {action(t('settings.connections.useCli'), () => onAuthChange('cli'))}
    </div>
  );
}

// The one row the Hive can reach today, laid out like the sources rows (#524): name, badge and one status line, the action on the right.
// gh CLI needs no connect step, so "entrar com GitHub" only switches the mode to api and lets an existing token show at once;
// "usar gh CLI" switches back.
function GithubRow({ auth, github, sourceNames, onConnect, onAuthChange, onOpenQuota }: GithubRowProps) {
  const line = `${statusText(auth, github)} · ${t('settings.connections.usedBy', { sources: sourceNames.join(', ') })}`;
  return (
    <div data-testid="connection-row" className="grid grid-cols-[10rem_minmax(0,1fr)_auto] items-center gap-4 border-t px-5 py-3">
      <span className="font-medium text-sm">{t('settings.connections.github')}</span>
      <div className="flex min-w-0 items-center gap-3">
        <Badge variant="secondary">{t(auth === 'cli' ? 'settings.auth.cli' : 'settings.auth.api')}</Badge>
        <div className="flex min-w-0 flex-col">
          <span className="text-muted-foreground text-xs">
            <span>{line}</span> · <button type="button" className="text-review" onClick={onOpenQuota}>{t('settings.connections.quota')}</button>
          </span>
          {auth === 'api' && github?.pending && <code className="select-all font-mono text-xs">{github.pending.userCode}</code>}
          {auth === 'api' && github?.error && <span className="text-destructive text-xs">{github.error}</span>}
        </div>
      </div>
      <GithubActions auth={auth} github={github} onConnect={onConnect} onAuthChange={onAuthChange} />
    </div>
  );
}

// a source's detail links here (#524): its connection line opens the list scrolled to this group
export const CONNECTIONS_ANCHOR = settingAnchor('settings.connections');

/** The flow list's connections card, scrolled to once the list has rendered (#524, #822): the detail's change link and the dialog's no-site link. */
export const scrollToConnections = (): void => { requestAnimationFrame(() => document.getElementById(CONNECTIONS_ANCHOR)?.scrollIntoView({ block: 'start' })); };

export interface ConnectionsGroupProps { githubRow?: GithubRowProps } // GitHub's row only when a GitHub source exists (#817)

type Service = 'jira' | 'clickup'; // what connects from here; GitHub's row has its own sign-in
const SERVICES: readonly { id: Service; label: MessageKey }[] = [{ id: 'jira', label: 'settings.connections.jira' }, { id: 'clickup', label: 'settings.connections.clickup' }];

interface AddConnectionProps { openForm: Service | undefined; buttonRef: Ref<HTMLButtonElement>; onChoose(service: Service): void }

// The form opens once the menu is gone (#1243): the menu's focus hand-back would take the focus from the form's first field. Choosing the
// service whose form is already open keeps the default, the focus on the button
function AddConnection({ openForm, buttonRef, onChoose }: AddConnectionProps) {
  const chosen = useRef<Service>(undefined);
  const onCloseAutoFocus = (event: Event): void => {
    const service = chosen.current;
    chosen.current = undefined;
    if (service === undefined || service === openForm) return;
    event.preventDefault();
    onChoose(service);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button ref={buttonRef} type="button" variant="ghost" size="sm">{t('settings.connections.add')}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
        {SERVICES.map(({ id, label }) => <DropdownMenuItem key={id} onSelect={() => { chosen.current = id; }}>{t(label)}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The one open new-connection form, and the focus back on `+ conexão` once none is. close takes the form's own service: a connect that ends
// after the user moved to the other service must not close that one's form
function useNewForm() {
  const [openForm, setOpenForm] = useState<Service>();
  const addRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    const isFree = document.activeElement === null || document.activeElement === document.body; // else the user already types in a row's form
    if (wasOpen.current && openForm === undefined && isFree) addRef.current?.focus();
    wasOpen.current = openForm !== undefined;
  }, [openForm]);
  const close = (service: Service): void => setOpenForm((open) => (open === service ? undefined : open));
  return { openForm, addRef, choose: setOpenForm, close };
}

/** conexões (#524): one row per service the Hive can reach. The card always renders (#817): GitHub's row only when a GitHub source exists, then
 * one row per connected Jira site and ClickUp workspace (#1243), then the open new-connection form. */
export function ConnectionsGroup({ githubRow }: ConnectionsGroupProps) {
  const jira = useJiraSites();
  const clickup = useClickupTeams();
  const { openForm, addRef, choose, close } = useNewForm();
  const isEmpty = githubRow === undefined && jira.sites?.length === 0 && clickup.teams?.length === 0 && openForm === undefined;
  return (
    <SettingsGroup
      title="settings.connections" hint="settings.connections.hint" flush
      action={<AddConnection openForm={openForm} buttonRef={addRef} onChoose={choose} />}
    >
      {isEmpty && <p className="border-t px-5 py-3 text-muted-foreground text-xs">{t('settings.connections.empty')}</p>}
      {githubRow && <GithubRow {...githubRow} />}
      <JiraConnections jira={jira} />
      <ClickupConnections clickup={clickup} />
      {openForm === 'jira' && <JiraConnectForm onSubmit={jira.connect} onClose={() => close('jira')} />}
      {openForm === 'clickup' && <ClickupConnectForm onSubmit={clickup.connect} onClose={() => close('clickup')} />}
    </SettingsGroup>
  );
}
