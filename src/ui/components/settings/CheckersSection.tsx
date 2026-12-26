import { useState } from 'react';
import { type Described, describeInstall, installActions, StateLine } from '@/components/settings/InstallRow';
import { type LanguageMachines, onlyMachine } from '@/components/settings/language-machines';
import { MachineLines } from '@/components/settings/MachineLines';
import { WorkspaceScopePicker } from '@/components/settings/WorkspaceScopePicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { t } from '@/i18n';
import { splitArgs } from '@/lib/new-session';
import { type CheckerDraft, DEFAULT_FORMATTER_DRAFT, type LanguageDraft } from '@/lib/settings-format';
import { isServerInstalled, listOf, serverStateOn } from '@/lib/settings-languages';
import { type CheckerDef, checkersOf, shownCommand } from '../../../checkers';
import { inScope, type LanguageDef, serverDef } from '../../../languages';
import type { CheckerId, CheckerState, InstallAction, InstallState, ServerId } from '../../../types.js';

interface CheckersSectionProps {
  language: LanguageDef; draft: LanguageDraft; names: readonly string[]; machines: LanguageMachines; states?: CheckerState[]; onChange(draft: LanguageDraft): void;
}
interface RowProps { def: CheckerDef; setting?: CheckerDraft; state?: CheckerState; machines: LanguageMachines; names: readonly string[]; onChange(setting: CheckerDraft): void }
interface ButtonsProps { install?: InstallState; isLogShown: boolean; onLog(): void; onAct(action: InstallAction): void }

const and = (): string => t('settings.formatters.and');
// Off by its own setting: switched off, or in no workspace
const isOff = (setting: CheckerDraft | undefined): boolean => setting !== undefined && (!setting.enabled || (setting.workspaces !== 'all' && setting.workspaces.length === 0));

// The switch with no setting saved (#782, the handoff's default): on when found in a selected workspace, or installed by the Hive
const isShownOn = (setting: CheckerDraft | undefined, found: string[], isInstalled: boolean): boolean => setting?.enabled ?? (found.length > 0 || isInstalled);

// A command-line row's state (#782): where it was found, nowhere, or off
function cliState(found: string[], setting: CheckerDraft | undefined): Described {
  if (isOff(setting)) return { text: t('settings.install.off') };
  return found.length > 0 ? { text: t('settings.checkers.foundIn', { workspaces: listOf(found, and()) }), tone: 'working' } : { text: t('settings.checkers.notFound') };
}

// Whether the Hive's copy serves a workspace: on the one machine in use, or on the workspace's own (#1350). One not saved yet has none
const hiveServes = (machines: LanguageMachines, server: ServerId) => (name: string): boolean => {
  const machine = onlyMachine(machines) ?? machines.workspaces.find((w) => w.name === name)?.machine;
  return machine !== undefined && serverStateOn(machines.installs, machine, server)?.state === 'installed';
};

// A language-server row's origin note (#782): the project's copy wins where it is; elsewhere the Hive's, when it has one
function origin(found: string[], selected: string[], isInstalled: boolean, isServed: (name: string) => boolean): string {
  if (found.length === 0) return t((selected.length === 0 ? isInstalled : selected.some(isServed)) ? 'settings.checkers.usesHive' : 'settings.checkers.installOrAdd');
  const elsewhere = selected.some((name) => !found.includes(name) && isServed(name)) ? t('settings.checkers.elsewhereHive') : '';
  return `${t('settings.checkers.projectWins', { workspaces: listOf(found, and()) })}${elsewhere}`;
}

// A language-server row's actions, as the language's server row has them: they act at once, outside the Settings footer
function InstallButtons({ install, isLogShown, onLog, onAct }: ButtonsProps) {
  return (
    <div className="flex items-center gap-1">
      {install?.state === 'failed' && <Button type="button" variant="link" size="xs" className="h-auto p-0 text-review" onClick={onLog}>{t(isLogShown ? 'settings.install.hideLog' : 'settings.install.showLog')}</Button>}
      {installActions(install).map(({ action, label, variant }) => <Button key={action} type="button" size="sm" variant={variant} onClick={() => onAct(action)}>{t(label)}</Button>)}
    </div>
  );
}

// What a row says of itself: its state unless each machine's line says it, then where it comes from and its command
function CheckerNotes({ def, setting, machines, install, found, selected }: Pick<RowProps, 'def' | 'setting' | 'machines'> & { install?: InstallState; found: string[]; selected: string[] }) {
  const isLsp = def.kind === 'lsp';
  const isPerMachine = isLsp && onlyMachine(machines) === undefined;
  const command = shownCommand(def, splitArgs((setting ?? DEFAULT_FORMATTER_DRAFT).args));
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-xs">
      {!isPerMachine && <StateLine described={isLsp ? describeInstall(install, isOff(setting), '') : cliState(found, setting)} isPlain={isLsp && install?.state === 'installed' && !isOff(setting)} />}
      <span className="text-muted-foreground">{isLsp ? origin(found, selected, isServerInstalled(machines.installs, def.server), hiveServes(machines, def.server)) : t('settings.checkers.detected')}</span>
      <span title={command} className="truncate font-mono text-muted-foreground">{command}</span>
    </div>
  );
}

/** One checker of the language (#782): name and kind, its install actions (a language-server one), its switch; its state, origin and command
 * beside its chips; a line per machine when several are in use (#1350); its extra arguments. The switch, chips and args wait for the footer. */
function CheckerRow({ def, setting, state, machines, names, onChange }: RowProps) {
  const [isLogShown, setLogShown] = useState(false);
  const base = setting ?? DEFAULT_FORMATTER_DRAFT; // a change from no setting starts from the config's default: on, no args, everywhere
  const selected = names.filter((name) => inScope(base.workspaces, name));
  const found = (state?.found ?? []).filter((name) => selected.includes(name));
  const server = def.kind === 'lsp' ? def.server : undefined;
  const only = onlyMachine(machines);
  const install = server !== undefined && only !== undefined ? serverStateOn(machines.installs, only, server) : undefined;
  const via = server !== undefined ? t('settings.checkers.lsp', { via: t(`settings.server.via.${serverDef(server).install}`) }) : t('settings.checkers.cli');
  const isOffPerMachine = server !== undefined && only === undefined && isOff(setting);
  return (
    <fieldset aria-label={def.id} className="flex min-w-0 flex-col gap-2 border-b px-3 py-2.5 last:border-b-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3">
        <div className="flex min-w-0 items-baseline gap-2"><span className="font-mono text-sm">{def.id}</span><span className="truncate text-muted-foreground text-xs">{isOffPerMachine ? `${via} · ${t('settings.install.off')}` : via}</span></div>
        {server !== undefined && only !== undefined ? <InstallButtons install={install} isLogShown={isLogShown} onLog={() => setLogShown(!isLogShown)} onAct={(action) => machines.act({ kind: 'server', id: server }, action, only)} /> : <span />}
        <Switch aria-label={t('settings.checkers.use', { name: def.id })} checked={isShownOn(setting, found, server !== undefined && isServerInstalled(machines.installs, server))} onCheckedChange={(enabled) => onChange({ ...base, enabled })} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,12rem)] items-center gap-3">
        <CheckerNotes def={def} setting={setting} machines={machines} install={install} found={found} selected={selected} />
        <WorkspaceScopePicker label={t('settings.scope.of', { item: def.id })} scope={base.workspaces} names={names} onChange={(workspaces) => onChange({ ...base, workspaces })} />
      </div>
      {server !== undefined && only === undefined && <div className="border-b"><MachineLines server={server} isOff={isOff(setting)} machines={machines} /></div>}
      {install?.state === 'installing' && <Progress value={install.percent} aria-label={t('settings.install.progress', { name: def.id })} className="h-1.5 bg-accent" indicatorClassName="bg-foreground" />}
      {install?.state === 'failed' && isLogShown && <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border bg-background px-2.5 py-2 font-mono text-muted-foreground text-xs">{install.log}</pre>}
      <Input aria-label={t('settings.checkers.argsOf', { name: def.id })} spellCheck={false} className="font-mono text-xs" placeholder={t('settings.checkers.args')} value={base.args} onChange={(e) => onChange({ ...base, args: e.target.value })} />
    </fieldset>
  );
}

/** A language's checkers (#782), in the catalog's order: its language-server ones, then its command-line ones. */
export function CheckersSection({ language, draft, names, machines, states, onChange }: CheckersSectionProps) {
  const defs = checkersOf(language.id);
  const setChecker = (id: CheckerId) => (setting: CheckerDraft): void => onChange({ ...draft, checkers: { ...draft.checkers, [id]: setting } });
  return (
    <div className="flex flex-col rounded-md border">
      {defs.map((def) => (
        <CheckerRow key={def.id} def={def} setting={draft.checkers[def.id]} state={states?.find((s) => s.id === def.id)} machines={machines} names={names} onChange={setChecker(def.id)} />
      ))}
      {defs.length === 0 && <p className="p-3 text-muted-foreground text-xs">{t('settings.checkers.none')}</p>}
    </div>
  );
}
