import type { DistroHealth, HealthPoint, HealthSnapshot, MachineHealth, WorktreesSize } from '../../../health/types.js';
import { WSL_MACHINE_PREFIX } from '../../../types.js';
import { HealthAlert } from '@/components/monitor/HealthAlert';
import { HealthChart } from '@/components/monitor/HealthChart';
import { HEALTH_BODY, HealthRow } from '@/components/monitor/HealthRow';
import { t } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { averageOf, MEMORY_RISE, memorySplit, NOT_READ, sizeText, SWAP_RISE, type Trend, trendOf, usageText } from '@/lib/monitor-health';

const PERCENT = 100;
const SYSTEM: Readonly<Record<string, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const NO_POINTS: readonly HealthPoint[] = [];
const UNKNOWN: Trend = { kind: 'unknown' };
const sizeOr = (bytes: number | undefined): string => (bytes === undefined ? NOT_READ : sizeText(bytes));
const HighWord = () => <span className="text-waiting">{t('monitor.machine.high')}</span>;
// Steady or rising, in one word; undefined while it is not known
const trendWord = ({ kind }: Trend): string | undefined => (kind === 'unknown' ? undefined : t(`monitor.machine.${kind}`));

/** What máquina's title says on its right, closed too: the system and its cores, or the high pressure in their place. */
export function MachineAside({ machine }: { machine?: MachineHealth }) {
  if (machine === undefined) return null;
  const system = SYSTEM[machine.platform] ?? machine.platform;
  const cores = machine.cores === undefined ? [] : [t('monitor.machine.cores', { n: machine.cores })];
  return <span className="max-w-[calc(100%-70px)] truncate">{machine.pressure === 'high' ? <><HighWord /> · {system}</> : [system, ...cores].join(' · ')}</span>;
}

function Cpu({ cpu, points, now }: { cpu?: number; points: readonly HealthPoint[]; now: number }) {
  const average = averageOf(points);
  return (
    <>
      <HealthRow label={t('monitor.machine.cpu')} note={average === undefined ? NOT_READ : t('monitor.machine.average', { n: average.minutes, percent: Math.round(average.value) })}>
        {cpu === undefined ? NOT_READ : `${Math.round(cpu)}%`}
      </HealthRow>
      <HealthChart points={points} max={PERCENT} now={now} label={t('monitor.machine.chart.cpu')} />
    </>
  );
}

const Swatch = ({ className }: { className: string }) => <span aria-hidden="true" className={`mr-[5px] inline-block size-1.5 rounded-[1px] align-[1px] ${className}`} />;

// The bar stays neutral under any pressure: its two tones say whose the memory is, and a status colour would say something else
function MemoryShare({ machine, hiveRam, trend }: { machine?: MachineHealth; hiveRam?: number; trend: Trend }) {
  const split = memorySplit(machine?.memory, hiveRam);
  const width = (bytes: number) => ({ width: `${(bytes / (machine?.memory?.total ?? 1)) * PERCENT}%` });
  const change = trend.kind === 'rising' ? t('monitor.machine.grew', { size: sizeText(trend.by), n: trend.minutes }) : (trendWord(trend) ?? NOT_READ);
  return (
    <>
      <div data-testid="memory-bar" className="flex h-1 flex-none gap-0.5 rounded-sm bg-accent">
        {split !== undefined && <><span style={width(split.hive)} className="rounded-l-sm bg-foreground" /><span style={width(split.rest)} className="rounded-r-sm bg-muted-foreground" /></>}
      </div>
      <div data-testid="memory-legend" className="flex flex-wrap gap-x-3 gap-y-0.5 whitespace-nowrap text-[11px] text-muted-foreground leading-[15px]">
        <span><Swatch className="bg-foreground" />{t('monitor.machine.hive')} {sizeOr(split?.hive)}</span>
        <span><Swatch className="bg-muted-foreground" />{t('monitor.machine.rest')} {sizeOr(split?.rest)}</span>
        <span className="ml-auto">{change}</span>
      </div>
    </>
  );
}

function Memory({ machine, points, hiveRam, now }: { machine?: MachineHealth; points: readonly HealthPoint[]; hiveRam?: number; now: number }) {
  const memory = machine?.memory;
  const isHigh = machine?.pressure === 'high';
  const trend = memory === undefined ? UNKNOWN : trendOf(points, memory.total * MEMORY_RISE);
  const word = trendWord(trend);
  const label = t('monitor.machine.chart.memory');
  return (
    <>
      <HealthRow label={t('monitor.machine.memory')} note={memory === undefined ? NOT_READ : usageText(memory)}>
        {isHigh ? <HighWord /> : machine?.pressure === 'normal' && t('monitor.machine.normal')}
      </HealthRow>
      <HealthChart points={points} max={memory?.total ?? 0} now={now} isHigh={isHigh} label={word === undefined ? label : `${label}: ${word}`} />
      <MemoryShare machine={machine} hiveRam={hiveRam} trend={trend} />
    </>
  );
}

function Disk({ free, worktrees }: { free?: number; worktrees?: WorktreesSize }) {
  const left = [...(worktrees?.unread ?? []), ...(worktrees?.notRunning ?? [])];
  return (
    <HealthRow
      label={t('monitor.machine.disk')} note={t('monitor.machine.worktrees', { size: sizeOr(worktrees?.size) })}
      noteTitle={left.length === 0 ? undefined : t('monitor.machine.worktreesPartial', { names: left.join(', ') })}
    >
      {free === undefined ? NOT_READ : t('monitor.machine.free', { size: sizeText(free) })}
    </HealthRow>
  );
}

// Two distros of one WSL 2 machine answer the same figures, the VM's: each keeps its row, and nothing adds them
const Distro = ({ distro, isFirst }: { distro: DistroHealth; isFirst: boolean }) => (
  <HealthRow label={isFirst ? t('monitor.machine.wsl') : undefined} note={distro.memory === undefined ? NOT_READ : usageText(distro.memory)}>
    {distro.machine.slice(WSL_MACHINE_PREFIX.length)}{distro.pressure === 'high' && <> · <HighWord /></>}
  </HealthRow>
);

interface SidebarMachineProps { health?: HealthSnapshot; hiveRam?: number; worktrees?: WorktreesSize; activities: readonly Activity[]; now: number }

/** The sidebar's máquina (#984): how the computer is, and under high memory pressure who holds memory with nothing running. */
export function SidebarMachine({ health, hiveRam, worktrees, activities, now }: SidebarMachineProps) {
  const machine = health?.machine;
  const isHigh = machine?.pressure === 'high';
  const swap = machine?.swap;
  const swapTrend = swap === undefined ? UNKNOWN : trendOf(health?.history.swap ?? NO_POINTS, SWAP_RISE);
  const isSwapRising = swapTrend.kind === 'rising';
  return (
    <div className={HEALTH_BODY}>
      {isHigh && <HealthAlert notRunning={health?.notRunning} activities={activities} isSwapRising={isSwapRising} />}
      <Cpu cpu={machine?.cpu} points={health?.history.cpu ?? NO_POINTS} now={now} />
      <Memory machine={machine} points={health?.history.memory ?? NO_POINTS} hiveRam={hiveRam} now={now} />
      <HealthRow label={t('monitor.machine.swap')} note={trendWord(swapTrend) ?? NOT_READ}>
        <span className={isHigh && isSwapRising ? 'text-waiting' : undefined}>{sizeOr(swap?.used)}</span>
      </HealthRow>
      <Disk free={machine?.diskFree} worktrees={worktrees} />
      {health?.distros?.map((distro, i) => <Distro key={distro.machine} distro={distro} isFirst={i === 0} />)}
    </div>
  );
}
