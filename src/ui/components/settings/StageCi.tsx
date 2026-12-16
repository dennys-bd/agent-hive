import { EntryList } from '@/components/settings/EntryList';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { type MessageKey, t } from '@/i18n';
import type { StageDraft } from '@/lib/settings-stages';
import { CI_CHECKS, type CiChecks } from '../../../types';

// The CI condition's options (#834, #1187): which checks count, the list under só estes, how long each may take and may queue, the re-run switch and
// the note on what a failure is.

interface StageCiProps { id: string; stage: StageDraft; isRefused?: boolean; onUpdate(patch: Partial<StageDraft>): void }

const WHICH: Record<CiChecks, MessageKey> = {
  required: 'settings.stages.ci.which.required', all: 'settings.stages.ci.which.all', list: 'settings.stages.ci.which.list',
};

function WhichSelect({ id, stage, onUpdate }: StageCiProps) {
  return (
    <div className="flex w-54 max-w-full flex-col gap-1">
      <Label htmlFor={`${id}-ciChecks`}>{t('settings.stages.ci.which')}</Label>
      <Select value={stage.ciChecks} onValueChange={(picked) => onUpdate({ ciChecks: CI_CHECKS.find((c) => c === picked) ?? 'required' })}>
        <SelectTrigger id={`${id}-ciChecks`} className="w-full"><SelectValue>{t(WHICH[stage.ciChecks])}</SelectValue></SelectTrigger>
        <SelectContent>{CI_CHECKS.map((c) => <SelectItem key={c} value={c}>{t(WHICH[c])}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}

// espera até or fila até (#598): mono, empty = no limit
function Limit({ id, label, value, onChange }: { id: string; label: MessageKey; value: string; onChange(value: string): void }) {
  return (
    <div className="flex w-30 flex-col gap-1">
      <Label htmlFor={id}>{t(label)}</Label>
      <Input id={id} className="font-mono" placeholder={t('settings.stages.ci.timeout.placeholder')} defaultValue={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** The CI row's options, wrapping on one line; the check list takes its own in a narrow container. isRefused: the last save was refused, so an
 * empty check list says why. */
export function StageCi({ id, stage, isRefused, onUpdate }: StageCiProps) {
  const isList = stage.ciChecks === 'list';
  return (
    <div className={`flex flex-wrap gap-x-4 gap-y-3 ${isList ? 'items-start' : 'items-end'}`}>
      <WhichSelect id={id} stage={stage} onUpdate={onUpdate} />
      {isList && (
        <EntryList
          id={`${id}-checks`} kind="check" label={t('settings.stages.ci.checks')} hint={t('settings.stages.ci.checks.hint')} placeholder={t('settings.stages.ci.checks.placeholder')}
          className="flex-[1_1_calc(100%-232px)] @max-[600px]:basis-full" empty={t('settings.stages.ci.checks.empty')} isRefused={isRefused} entries={{ list: stage.checks, refused: stage.refusedCheck }}
          onChange={({ list, refused }) => onUpdate({ checks: list, refusedCheck: refused })}
        />
      )}
      <Limit id={`${id}-ciTimeout`} label="settings.stages.ci.timeout" value={stage.timeout} onChange={(timeout) => onUpdate({ timeout })} />
      <Limit id={`${id}-ciQueueTimeout`} label="settings.stages.ci.queueTimeout" value={stage.queueTimeout} onChange={(queueTimeout) => onUpdate({ queueTimeout })} />
      <div className="flex items-start gap-3 self-center">
        <Switch id={`${id}-rerunOnce`} className="mt-0.5" checked={stage.rerunOnce} aria-describedby={`${id}-rerunOnce-hint`} onCheckedChange={(rerunOnce) => onUpdate({ rerunOnce })} />
        <div className="flex flex-col">
          <Label htmlFor={`${id}-rerunOnce`}>{t('settings.stages.ci.rerunOnce')}</Label>
          <p id={`${id}-rerunOnce-hint`} className="text-muted-foreground text-xs">{t('settings.stages.ci.rerunOnce.hint')}</p>
        </div>
      </div>
      <p className="basis-full text-muted-foreground text-xs">{t('settings.stages.ci.note')}</p>
    </div>
  );
}
