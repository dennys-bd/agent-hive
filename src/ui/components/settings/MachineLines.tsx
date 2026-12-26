import { useLayoutEffect, useRef, useState } from 'react';
import { type Described, describeInstall, installActions, StateLine } from '@/components/settings/InstallRow';
import { type LanguageMachines, NO_NODE } from '@/components/settings/language-machines';
import { listOf, machineName, placeOf } from '@/components/settings/machine-copy';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { t } from '@/i18n';
import { isUpdate, lineKey, type MachineRead } from '@/lib/settings-languages';
import { serverDef } from '../../../languages.js';
import { type InstallState, LOCAL_MACHINE, type ServerId } from '../../../types.js';

interface MachineLinesProps { server: ServerId; isOff: boolean; machines: LanguageMachines }
interface LineProps extends MachineLinesProps { read: MachineRead }
type Actions = ReturnType<typeof installActions>;

const JOIN = ' · ';
const RECHECK = installActions({ state: 'requires', tool: '' });
const INSTALLS: readonly string[] = ['install', 'update']; // the actions the server refuses on a Windows without Git, for what does not only unpack (#1349); a retry is an install

function unreadText(reason: string): string {
  if (reason === 'stopped') return t('settings.install.stopped');
  if (reason === 'node_downloading') return t('settings.install.nodeDownloading');
  return NO_NODE.includes(reason) ? t('settings.install.noNode') : t('settings.install.outOfReach');
}

// The state's words on one machine, a missing Git beside them where it stops the button
function lineState(read: MachineRead, state: InstallState | undefined, isChecking: boolean, isHeld: boolean): Described {
  if (read.read === 'reading') return { text: t('settings.install.reading') };
  if (read.read === 'refused') return read.id === LOCAL_MACHINE ? describeInstall(undefined, false, '') : { text: unreadText(read.reason) };
  if (isChecking) return { text: t('settings.install.checking') };
  const hint = state?.state === 'requires' ? t('settings.install.requiresOn', { tool: state.tool, place: placeOf(read.id) }) : '';
  const described = describeInstall(state, false, hint); // off is said once, beside the server's name
  return isHeld ? { ...described, second: [...(described.second ? [described.second] : []), t('settings.install.needsGit')].join(JOIN) } : described;
}

function actionsOf(server: ServerId, state: InstallState | undefined, isChecking: boolean): Actions {
  if (isChecking) return RECHECK;
  const isSystem = serverDef(server).install === 'system'; // the Hive installed nothing, so there is nothing to remove
  return installActions(state).filter(({ action }) => !(isSystem && action === 'remove'));
}

// A new state replaces the buttons, and the focus of whoever pressed one would go with them. Only then: a line that changes by itself never
// takes the focus from where the person is. React sends no blur for a button it removes, so isInside still says it was here
function useLineFocus(shown: string) {
  const box = useRef<HTMLDivElement>(null);
  const isInside = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: shown is what the effect waits for: the line's buttons changed
  useLayoutEffect(() => {
    if (!isInside.current || document.activeElement !== document.body) return;
    const next = box.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    if (next) next.focus();
    else isInside.current = false; // the focus is gone from here, so a later change must not call it back
  }, [shown]);
  return { box, focus: { onFocus: () => { isInside.current = true; }, onBlur: () => { isInside.current = false; } } }; // for each button of the line
}

function MachineLine({ server, isOff, machines, read }: LineProps) {
  const [isLogShown, setLogShown] = useState(false);
  const { id } = read;
  const state = read.read === 'read' ? read.servers[server] : undefined;
  const isChecking = read.read === 'read' && machines.checking.has(lineKey(id, server));
  const actions = actionsOf(server, state, isChecking);
  const isHeld = id === LOCAL_MACHINE && machines.needsGit && serverDef(server).install !== 'github' && (state?.state === 'absent' || state?.state === 'failed' || (state !== undefined && isUpdate(state)));
  const { box, focus } = useLineFocus(`${state?.state} ${actions.map((a) => a.action).join(' ')}`);
  const names = { server, place: placeOf(id) };
  const logLabel = t(isLogShown ? 'settings.install.hideLog' : 'settings.install.showLog');
  return (
    <li className="grid min-h-13 grid-cols-[9.5rem_minmax(0,1fr)_auto] items-center gap-x-3 border-t py-2 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-1.5">
          <span title={machineName(id)} className="truncate font-medium">{machineName(id)}</span>
          {id !== LOCAL_MACHINE && <Badge variant="secondary" className="h-4 py-0">WSL</Badge>}
        </span>
        <span className="truncate text-muted-foreground">{listOf(machines.workspaces.filter((w) => w.machine === id).map((w) => w.name))}</span>
      </div>
      <div role="status"><StateLine described={lineState(read, state, isChecking, isHeld)} isPlain={state?.state === 'installed' && !isOff} /></div>
      <div ref={box} className="flex items-center gap-2">
        {state?.state === 'failed' && (
          <Button {...focus} type="button" variant="link" size="xs" className="h-auto p-0 text-review" aria-expanded={isLogShown} aria-label={t('settings.install.logActOn', { action: logLabel, ...names })} onClick={() => setLogShown(!isLogShown)}>{logLabel}</Button>
        )}
        {actions.map(({ action, label, variant }) => (
          <Button
            key={action} {...focus} type="button" size="sm" variant={variant} className="aria-disabled:cursor-default aria-disabled:opacity-50" disabled={isHeld && INSTALLS.includes(action)} aria-disabled={isChecking || undefined}
            aria-label={t('settings.install.actOn', { action: t(label), ...names })} onClick={() => { if (!isChecking) machines.act({ kind: 'server', id: server }, action, id); }}
          >{t(label)}</Button>
        ))}
      </div>
      {state?.state === 'installing' && <Progress value={state.percent} aria-label={t('settings.install.progressOn', names)} className="col-span-full mt-2 h-1.5 bg-accent" indicatorClassName="bg-foreground" />}
      {state?.state === 'failed' && isLogShown && (
        <section aria-label={t('settings.install.logOf', names)} className="col-span-full mt-2">
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border bg-background p-2 font-mono text-muted-foreground">{state.log}</pre>
        </section>
      )}
    </li>
  );
}

/** One server on each machine in use (#1350), when there are several: its state there, its actions, its progress and its log. The server's name,
 *  its source and its chips are said once, by the box or the checker's row around it. */
export function MachineLines({ server, isOff, machines }: MachineLinesProps) {
  return (
    <ul aria-label={t('settings.install.each', { server })} className="m-0 flex list-none flex-col p-0">
      {machines.installs.machines.map((read) => <MachineLine key={read.id} server={server} isOff={isOff} machines={machines} read={read} />)}
    </ul>
  );
}
