// Settings › app, "telemetry" (#761): the answer, what is stored and its deletion. All of it goes through its own routes at once: nothing here
// touches the draft or the save bar. The design handoff of settings.hv.html is authoritative for this layout.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { PolicyLink } from '@/components/PolicyLink';
import { REFUSAL } from '@/components/settings/FlowRow';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { TelemetryHistory } from '@/components/settings/TelemetryHistory';
import { TelemetryId } from '@/components/settings/TelemetryId';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { Telemetry } from '@/hooks/use-telemetry';
import { type MessageKey, t } from '@/i18n';
import { cardEntries, type SettingEntry } from '@/lib/settings-search';
import { blockOf } from '@/lib/telemetry';
import type { TelemetryBlock, TelemetryInfo, TelemetryStatus } from '../../../types';

const SWITCH_ID = 'settings-telemetry';
const HTTP_TOO_MANY = 429;
const BLOCK_TEXT: Record<TelemetryBlock, { key: MessageKey; variable?: string }> = {
  do_not_track: { key: 'settings.telemetry.block.env', variable: 'DO_NOT_TRACK' },
  product_disabled: { key: 'settings.telemetry.block.env', variable: 'AGENT_HIVE_TELEMETRY_DISABLED' },
  ci: { key: 'settings.telemetry.block.ci' }, no_key: { key: 'settings.telemetry.block.noKey' },
  benchmark_run: { key: 'settings.telemetry.block.benchmark' }, store_unavailable: { key: 'settings.telemetry.block.store' },
};
type Failure = 'on' | 'off' | 'many';

function stateKey(status: TelemetryStatus): MessageKey {
  if (status.state === 'enabled') return 'settings.telemetry.on';
  if (status.state === 'pending') return 'settings.telemetry.pending';
  return blockOf(status) === undefined ? 'settings.telemetry.off' : 'settings.telemetry.blocked';
}

function BlockReason({ block }: { block: TelemetryBlock }) {
  const { key, variable } = BLOCK_TEXT[block];
  const [before, after] = t(key).split('{name}');
  return <>{before}{variable && <span className="font-mono">{variable}</span>}{after}</>;
}

// The switch, which saves at once; a failure says what is true now, and goes with the next try
function Answer({ info, choose }: { info: TelemetryInfo; choose: Telemetry['choose'] }) {
  const [failure, setFailure] = useState<Failure>();
  const [isSaving, setIsSaving] = useState(false);
  const block = blockOf(info.status);
  const save = (isOn: boolean): void => {
    if (isSaving) return;
    setIsSaving(true);
    setFailure(undefined);
    void choose(isOn)
      .catch((err: { status?: number }) => setFailure(err.status === HTTP_TOO_MANY ? 'many' : isOn ? 'on' : 'off'))
      .finally(() => setIsSaving(false));
  };
  const saveAgain = (): void => {
    document.getElementById(SWITCH_ID)?.focus(); // the button goes with the error
    save(false);
  };
  const failures: Record<Failure, ReactNode> = {
    on: t('settings.telemetry.error.on'), many: t('settings.telemetry.error.many'),
    off: <>{t('settings.telemetry.error.off')} <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={saveAgain}>{t('settings.telemetry.error.off.retry')}</Button></>,
  };
  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-3">
      <Switch
        id={SWITCH_ID} className="mt-0.5" checked={info.status.state === 'enabled'} disabled={block !== undefined} aria-disabled={isSaving /* not disabled, which would drop the focus */} onCheckedChange={save}
        aria-describedby={`${SWITCH_ID}-state ${SWITCH_ID}-what${block === undefined ? '' : ` ${SWITCH_ID}-why`}`}
      />
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <Label htmlFor={SWITCH_ID}>{t('settings.telemetry.send')}</Label>
          <span id={`${SWITCH_ID}-state`} role="status" className={`text-xs ${info.status.state === 'enabled' ? 'text-working' : 'text-muted-foreground'}`}>{t(stateKey(info.status))}</span>
        </div>
        <p id={`${SWITCH_ID}-what`} className="text-muted-foreground text-xs">{t('settings.telemetry.send.hint', { sent: t('telemetry.sent.list'), never: t('telemetry.never.list') })}</p>
        {block !== undefined && <p id={`${SWITCH_ID}-why`} className="text-xs"><BlockReason block={block} /></p>}
        {failure !== undefined && <p role="alert" className={REFUSAL}>{failures[failure]}</p>}
      </div>
    </div>
  );
}

// After a deletion its button is gone, so the focus goes to the switch, or to the title where the switch is disabled. Radix hands the focus back
// on a timer as its dialog unmounts; this one is set after it
function useFocusAfterErase(isBlocked: boolean) {
  const title = useRef<HTMLHeadingElement>(null);
  const [erased, setErased] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a deletion moves the focus, a block that changes later does not
  useEffect(() => {
    if (erased === 0) return undefined;
    const timer = setTimeout(() => (isBlocked ? title.current : document.getElementById(SWITCH_ID))?.focus());
    return () => clearTimeout(timer);
  }, [erased]);
  return { title, onErased: () => setErased((n) => n + 1) };
}

export function TelemetryGroup({ telemetry }: { telemetry: Telemetry }) {
  const { info, refresh, choose, erase } = telemetry;
  const { title, onErased } = useFocusAfterErase(info !== undefined && blockOf(info.status) !== undefined);
  useEffect(() => void refresh(), [refresh]); // events were stored since the page loaded
  if (info === undefined) return null;
  return (
    <SettingsGroup title="settings.telemetry" hint="settings.telemetry.saves" action={<PolicyLink />} titleRef={title} isWide>
      <Answer info={info} choose={choose} />
      {(info.installId !== undefined || info.stored > 0) && <TelemetryId installId={info.installId} onErase={() => erase().then(onErased)} />}
      <TelemetryHistory info={info} />
    </SettingsGroup>
  );
}

/** The card's entries of the Settings search (#689): the id's only while there is one. */
export const searchEntries = ({ info }: Telemetry): SettingEntry[] =>
  cardEntries('app', 'settings.telemetry', [...(info?.installId === undefined ? [] : ['settings.telemetry.id' as const]), 'settings.telemetry.history']);
