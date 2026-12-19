// Settings › app, "tour and tips" (#937): the first-use tour again, and on macOS the Developer Tools permission with its steps. Nothing here
// is a setting: neither row touches the draft or the save bar.
import { useEffect, useState } from 'react';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { appOf, DevToolsCard, type SupportedDevTools } from '@/components/tour/DevToolsCard';
import { Button } from '@/components/ui/button';
import type { DevTools } from '@/hooks/use-dev-tools';
import type { Telemetry } from '@/hooks/use-telemetry';
import { type MessageKey, t } from '@/i18n';
import { cardEntries, type SettingEntry, settingAnchor } from '@/lib/settings-search';
import { isViewStateLoaded } from '@/lib/view-state';
import type { DevToolsStatus } from '../../../types';

/** What the card needs from App, and the telemetry card beside it (#761); absent on the first-run form, which has no dashboard to replay the tour over. */
export interface ToursProps { devTools: DevTools; telemetry?: Telemetry; hasUnsaved?: boolean; onReplay(): void } // hasUnsaved: Settings' own, over App's

const STATUS: Record<DevToolsStatus, { label: MessageKey; tone: string; hint: MessageKey; terminalHint: MessageKey }> = {
  notAllowed: { label: 'settings.devTools.notAllowed', tone: 'text-waiting', hint: 'settings.devTools.notAllowed.hint', terminalHint: 'settings.devTools.notAllowed.terminal' },
  reopen: { label: 'settings.devTools.reopen', tone: 'text-waiting', hint: 'settings.devTools.reopen.hint', terminalHint: 'settings.devTools.reopen.terminal' },
  allowed: { label: 'settings.devTools.allowed', tone: 'text-working', hint: 'settings.devTools.allowed.hint', terminalHint: 'settings.devTools.allowed.terminal' },
  unknown: { label: 'settings.devTools.unknown', tone: 'text-muted-foreground', hint: 'settings.devTools.unknown.hint', terminalHint: 'settings.devTools.unknown.hint' },
};

// The row tells a failed check; the open card keeps the last answer (known), so it does not lose the app's name and its button,
// unless that answer was allowed, which has no card
interface DevToolsRowProps { info: SupportedDevTools; known: SupportedDevTools; hasUnsaved?: boolean; refresh(): Promise<void> }

function DevToolsRow({ info, known, hasUnsaved, refresh }: DevToolsRowProps) {
  const [isOpen, setIsOpen] = useState(false);
  const app = appOf(info);
  const { label, tone, hint, terminalHint } = STATUS[info.status];
  const isAllowed = info.status === 'allowed';
  return (
    <div id={settingAnchor('settings.devTools')} className="flex items-start gap-3 border-t pt-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-sm">{t('settings.devTools')}<span className={`text-xs ${tone}`}>{t(label)}</span></div>
        <p className="text-muted-foreground text-xs">{t(app?.isHive === false ? terminalHint : hint, { app: app?.name ?? '' })}</p>
      </div>
      {!isAllowed && <Button type="button" variant="outline" size="sm" onClick={() => setIsOpen(true)}>{t(info.status === 'reopen' ? 'settings.devTools.howToReopen' : 'settings.devTools.howToAllow')}</Button>}
      {isOpen && !isAllowed && <DevToolsCard info={known.status === 'allowed' ? info : known} refresh={refresh} hasUnsaved={hasUnsaved} above="saveBar" close={{ label: 'settings.devTools.close', onClose: () => setIsOpen(false) }} />}
    </div>
  );
}

export function ToursGroup({ devTools: { info, known, refresh }, hasUnsaved, onReplay }: ToursProps) {
  useEffect(() => void refresh(), [refresh]); // the switch may have changed since the page loaded
  return (
    <SettingsGroup title="settings.tours">
      <div id={settingAnchor('settings.tours.replay')} className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm">{t('settings.tours.first')}</span>
          <p className="text-muted-foreground text-xs">{t('settings.tours.first.hint')}</p>
        </div>
        {/* with the view state not loaded the tour stays off (App), so there is nothing to replay */}
        <Button type="button" variant="outline" size="sm" title={t('settings.tours.replay.title')} disabled={!isViewStateLoaded()} onClick={onReplay}>{t('settings.tours.replay')}</Button>
      </div>
      {info?.supported && known?.supported && <DevToolsRow info={info} known={known} hasUnsaved={hasUnsaved} refresh={refresh} />}
    </SettingsGroup>
  );
}

/** The card's entries of the Settings search (#689): the permission's only where it applies. */
export const searchEntries = ({ devTools }: ToursProps): SettingEntry[] =>
  cardEntries('app', 'settings.tours', ['settings.tours.replay', ...(devTools.info?.supported ? ['settings.devTools' as const] : [])]);
