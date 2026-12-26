// The text beside an agent's name in Settings › execution (#482, #1341): on a Windows with WSL, the machines it is on; on one without, how to
// install it. settings.hv.html is authoritative for the words and the layout.
import { listOf, machineName } from '@/components/settings/machine-copy';
import { PageLink } from '@/components/settings/MachineRow';
import { InstallButton, Running, useWingetAction } from '@/components/settings/WingetAction';
import { t } from '@/i18n';
import type { AgentPlaces } from '@/lib/machine-facts';
import { gitLack, type MachinesRead } from '@/lib/machines';
import { agentName } from '../../../agents.js';
import { type AgentId, LOCAL_MACHINE, type MachineId } from '../../../types.js';

const JOIN = ' · ';
const HINT = 'min-w-0 text-muted-foreground text-xs';

interface AgentStatusProps { agent: AgentId; isDefault: boolean; isEnabled: boolean; places: AgentPlaces; read: MachinesRead }

// Windows first, so the distros' own list closes the sentence
function whereText(ids: readonly MachineId[]): string {
  const distros = ids.filter((id) => id !== LOCAL_MACHINE).map(machineName);
  return listOf([
    ...(ids.includes(LOCAL_MACHINE) ? [t('settings.agents.on.windows')] : []),
    ...(distros.length > 0 ? [t('settings.agents.on.distros', { distros: listOf(distros) })] : []),
  ]);
}

const placesText = ({ on, missingOn, unread }: AgentPlaces): string => [
  ...(on.length > 0 ? [whereText(on)] : []),
  ...(missingOn.length > 0 ? [t('settings.agents.missingOn', { places: whereText(missingOn) })] : []),
  ...unread.map(({ id, isStopped }) => t(isStopped ? 'settings.agents.stopped' : 'settings.agents.notChecked', { distro: machineName(id) })),
].join(JOIN);

function presentText({ agent, isEnabled, places, read }: AgentStatusProps): string {
  if (!isEnabled) return t('settings.agents.disabled', { agent: agentName(agent) });
  if (read.host.wsl === true) return placesText(places);
  if (places.state === 'installed') return t('settings.agents.installed');
  return t(read.machines === undefined ? 'tour.tools.checking' : 'settings.agents.unread');
}

const missingText = (agent: AgentId, isDefault: boolean, needsGit: boolean): string => [
  t('settings.agents.missing', { agent: agentName(agent) }),
  ...(needsGit ? [t('settings.agents.needsGit')] : []),
  ...(isDefault ? [t('settings.agents.missingDefault')] : []),
].join(JOIN);

// Windows without WSL (#1341): there is no machines card there, so the agent's own row installs it. With no winget only its page is left
function MissingOnWindows({ agent, isDefault, read }: Pick<AgentStatusProps, 'agent' | 'isDefault' | 'read'>) {
  const action = useWingetAction(agent, read);
  const hasWinget = read.host.winget === true;
  const installs = read.machines?.find(({ id }) => id === LOCAL_MACHINE)?.lacks.filter((lack) => lack.kind === 'install') ?? [];
  const url = installs.find((lack) => lack.what === agent)?.url;
  const page = url !== undefined && <PageLink url={url} label={t('settings.machines.page')} />;
  if (hasWinget && action.isRunning) return <span className="text-xs"><Running action={action} /></span>;
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs">
      {hasWinget && action.failure !== undefined
        ? (
          <span role="alert">
            {action.failure === 'failed' ? t('settings.agents.install.failed') : t('settings.agents.install.notFound', { agent: agentName(agent) })}{' '}{page}
            {isDefault && `${JOIN}${t('settings.agents.missingDefault')}`}
          </span>
        )
        : <span className={HINT}>{missingText(agent, isDefault, gitLack(read.machines) !== undefined)}</span>}
      {hasWinget ? <InstallButton action={action} /> : page && <span className="shrink-0">{page}</span>}
    </span>
  );
}

export function AgentStatus(props: AgentStatusProps) {
  const { agent, isDefault, places, read } = props;
  if (places.state !== 'missing') return <span className={HINT}>{presentText(props)}</span>;
  if (read.host.wsl === false) return <MissingOnWindows agent={agent} isDefault={isDefault} read={read} />;
  return <span className={HINT}>{missingText(agent, isDefault, false)}</span>;
}
