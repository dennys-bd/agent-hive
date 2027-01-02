import type { HealthSnapshot } from '../../../health/types.js';
import { HEALTH_BODY, HealthRow } from '@/components/monitor/HealthRow';
import { t } from '@/i18n';
import { NOT_READ, sizeText, type SourceRow, syncAge } from '@/lib/monitor-health';
import { compact } from '@/lib/usage';

const SECOND_MS = 1_000;

interface DaemonAsideProps { health?: HealthSnapshot; rows: readonly SourceRow[] }

/** What daemon's title says on its right, closed too: the pid, and a late sync before it. */
export function DaemonAside({ health, rows }: DaemonAsideProps) {
  const isLate = rows.some((row) => row.isLate);
  if (health === undefined) return null; // and nothing is late with no health
  return (
    <span className="max-w-[calc(100%-70px)] truncate">
      {isLate && <><span className="text-waiting">{t('monitor.daemon.syncLate')}</span> · </>}
      {t('monitor.daemon.pid')} <span className="font-mono">{health.daemon.pid}</span>
    </span>
  );
}

function SyncRow({ row, isFirst, now }: { row: SourceRow; isFirst: boolean; now: number }) {
  const age = syncAge(row, now);
  const note = row.isLate ? <span className="text-waiting">{`${age} · ${t('monitor.daemon.late')}`}</span> : <span>{age}</span>;
  return (
    <HealthRow label={isFirst ? t('monitor.daemon.sync') : undefined} title={row.error} note={note}>
      <span>{row.name}</span>
      {row.type !== undefined && <> <span className="text-muted-foreground">{t(`monitor.daemon.type.${row.type}`)}</span></>}
    </HealthRow>
  );
}

/** The sidebar's daemon (#984): how the Hive's own process is, and when each source last synced. */
export function SidebarDaemon({ health, rows, now }: DaemonAsideProps & { now: number }) {
  const daemon = health?.daemon;
  const loop = daemon?.eventLoop;
  return (
    <div className={HEALTH_BODY}>
      <HealthRow label={t('monitor.daemon.eventLoop')} note={loop === undefined ? NOT_READ : t('monitor.daemon.p99', { n: Math.round(loop.p99) })}>
        {loop === undefined ? NOT_READ : t('monitor.daemon.ms', { n: Math.round(loop.mean) })}
      </HealthRow>
      <HealthRow label={t('monitor.daemon.rss')} note={daemon === undefined ? NOT_READ : t('monitor.daemon.up', { time: compact(daemon.uptime * SECOND_MS) })}>
        {daemon?.rss === undefined ? NOT_READ : sizeText(daemon.rss)}
      </HealthRow>
      {rows.map((row, i) => <SyncRow key={row.name} row={row} isFirst={i === 0} now={now} />)}
    </div>
  );
}
