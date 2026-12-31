import type { ReactNode } from 'react';
import { Rich, TextButton } from '@/components/new-workspace/Rich';
import { PageLink } from '@/components/settings/MachineRow';
import { Line } from '@/components/settings/WorkspaceMachine';
import { SEGMENT } from '@/components/StartFields';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { accountKey, type NewRemoteForm } from '@/hooks/use-new-remote';
import { t } from '@/i18n';
import { ofMachine, onMachine } from '@/lib/new-workspace-words';
import type { RemoteTool } from '../../../new-workspace-types';
import { GITHUB_HOST, hostName } from '../../../repo-host';
import { TOOL_PAGES } from '../../../tool-pages';
import type { MachineId } from '../../../types';

export function RemoteSwitch({ id, form }: { id: string; form: NewRemoteForm }) {
  return (
    <div className="flex items-start gap-2.5">
      <Switch id={id} checked={form.isOn} aria-describedby={`${id}-hint`} onCheckedChange={(isOn) => form.change({ isOn })} />
      <div className="flex flex-col gap-1">
        <Label htmlFor={id}>{t('newWorkspace.remote')}</Label>
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">{t('newWorkspace.remote.hint')}</p>
      </div>
    </div>
  );
}

const hostWord = (host: string): 'github' | 'gitlab' => (host === GITHUB_HOST ? 'github' : 'gitlab');

interface NoticeProps { form: NewRemoteForm; machine: MachineId; onOpenAccounts(): void; onLocalOnly?(): void }

// What the accounts' read left out, or why there is none, with the ways on after it
function AccountsNotice({ form, machine, onOpenAccounts, onLocalOnly }: NoticeProps) {
  const { data, error, again } = form.accounts;
  const where = onMachine(machine);
  const line = (text: ReactNode, isRead: boolean, tools: readonly RemoteTool[] = []): ReactNode => (
    <Line tone="slow">
      <span>{text}</span>
      {tools.map((tool) => <span key={tool}> · <PageLink url={TOOL_PAGES[tool]} label={t('newWorkspace.tool.install', { tool })} /></span>)}
      {' · '}<TextButton onClick={again}>{t(isRead ? 'newWorkspace.checkAgain' : 'newWorkspace.tryAgain')}</TextButton>
      {form.usable.length === 0 && onLocalOnly !== undefined && <> · <TextButton onClick={onLocalOnly}>{t('newWorkspace.localOnly')}</TextButton></>}
    </Line>
  );
  if (error !== undefined) return line(t('newWorkspace.accounts.failed'), false);
  if (data === undefined) return null;
  if (data.missing.length === 2) return line(t('newWorkspace.tools.missing', { machine: where }), true, data.missing);
  const [missing] = data.missing;
  if (data.unread.length > 0) return line(t('newWorkspace.logins.failed', { machine: where }), false);
  if (form.usable.length === 0) return line(<Rich text={t('newWorkspace.accounts.none', { machine: where })} onLink={onOpenAccounts} />, true, data.missing);
  if (missing === undefined) return null;
  return line(t('newWorkspace.tool.missing', { tool: missing, machine: where, host: missing === 'gh' ? 'GitHub' : 'GitLab' }), true, data.missing);
}

function AccountSelect({ id, form, machine }: { id: string; form: NewRemoteForm; machine: MachineId }) {
  const all = form.accounts.data?.accounts ?? [];
  const hosts = [...new Set(all.map(({ host }) => host))];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={`${id}-account`}>{t('newWorkspace.account')}</Label>
      <Select
        value={form.account === undefined ? '' : accountKey(form.account)} disabled={form.accounts.isReading}
        onValueChange={(key) => { const account = all.find((each) => accountKey(each) === key); if (account !== undefined) form.change({ account }); }}
      >
        <SelectTrigger id={`${id}-account`} className="w-full"><SelectValue placeholder={t('newWorkspace.accounts.reading')} /></SelectTrigger>
        <SelectContent>
          {hosts.map((host) => (
            <SelectGroup key={host}>
              <SelectLabel>{host}</SelectLabel>
              {all.filter((each) => each.host === host).map((each) => (
                <SelectItem key={accountKey(each)} value={accountKey(each)} disabled={!form.usable.includes(each)}>
                  {each.login} · {each.host}
                  <span className="text-muted-foreground text-xs">{each.from === 'hive' ? t('newWorkspace.account.hive') : t('newWorkspace.account.login', { machine: ofMachine(machine) })}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function OwnerLine({ form }: { form: NewRemoteForm }) {
  const { account, ownersRead } = form;
  if (account === undefined) return null;
  const host = hostWord(account.host);
  if (ownersRead.isReading) return <Line>{t(`newWorkspace.owners.reading.${host}`)}</Line>;
  if (ownersRead.error === undefined) return null;
  return <Line tone="slow"><span>{t(`newWorkspace.owners.failed.${host}`, { account: account.login })}</span> · <TextButton onClick={ownersRead.again}>{t('newWorkspace.tryAgain')}</TextButton></Line>;
}

function OwnerAndName({ id, form }: { id: string; form: NewRemoteForm }) {
  const { account, owner, repository } = form;
  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="flex min-w-0 flex-col gap-2">
        <Label htmlFor={`${id}-owner`}>{t('newWorkspace.owner')}</Label>
        <Select value={owner} disabled={account === undefined} onValueChange={(path) => { if (path !== '') form.change({ owner: path }); }}>
          <SelectTrigger id={`${id}-owner`} className="w-full"><SelectValue placeholder="—" /></SelectTrigger>
          <SelectContent>
            {form.owners.map(({ path, kind }) => (
              <SelectItem key={path} value={path}>{path}<span className="text-muted-foreground text-xs">{t(`newWorkspace.owner.${kind}`)}</span></SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <Label htmlFor={`${id}-repo`}>{t('newWorkspace.repo')}</Label>
        <Input
          id={`${id}-repo`} className="font-mono" value={repository} disabled={account === undefined} autoComplete="off" spellCheck={false}
          aria-invalid={form.isNameBad || form.isTaken ? true : undefined} aria-describedby={`${id}-repo-problem`} onChange={(e) => form.change({ repository: e.target.value })}
        />
      </div>
    </div>
  );
}

/** The account, the owner, the name and who sees it (#1400). onLocalOnly: absent once the workspace exists and only its remote is left. */
export function RemoteFields({ id, form, machine, onOpenAccounts, onLocalOnly }: { id: string } & NoticeProps) {
  const { account, owner, repository, accounts } = form;
  const hasFields = accounts.isReading || account !== undefined;
  const slug = `${owner}/${repository}`;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {hasFields && <AccountSelect id={id} form={form} machine={machine} />}
      <div role="status" className="empty:hidden"><AccountsNotice form={form} machine={machine} onOpenAccounts={onOpenAccounts} onLocalOnly={onLocalOnly} /></div>
      {hasFields && (
        <>
          <OwnerAndName id={id} form={form} />
          <div role="status" className="empty:hidden"><OwnerLine form={form} /></div>
          <div id={`${id}-repo-problem`} role="alert" className="empty:hidden">
            {form.isNameBad && <Line tone="bad">{t('newWorkspace.error.repoFormat')}</Line>}
            {form.isTaken && account !== undefined && <Line tone="bad">{t('newWorkspace.error.repoTaken', { repo: slug, host: hostName(account.host) })}</Line>}
          </div>
          <div className="flex min-w-0 items-center gap-3">
            <ToggleGroup
              type="single" aria-label={t('newWorkspace.visibility')} value={form.isPrivate ? 'private' : 'public'} className="w-44 shrink-0 gap-0.5 bg-muted p-0.5"
              onValueChange={(value) => { if (value !== '') form.change({ isPrivate: value === 'private' }); }}
            >
              <ToggleGroupItem value="private" className={SEGMENT}>{t('newWorkspace.private')}</ToggleGroupItem>
              <ToggleGroupItem value="public" className={SEGMENT}>{t('newWorkspace.public')}</ToggleGroupItem>
            </ToggleGroup>
            {account !== undefined && <span className="min-w-0 font-mono text-muted-foreground text-xs [overflow-wrap:anywhere]">{`${account.host}/${slug}`}</span>}
          </div>
        </>
      )}
    </div>
  );
}
