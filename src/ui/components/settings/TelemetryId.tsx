// The installation id and its deletion, in Settings › app › telemetry (#761). Deleting is no loss of work, so its button is the neutral primary.
import { CheckIcon, CopyIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DialogBase } from '@/components/DialogBase';
import { PolicyLink } from '@/components/PolicyLink';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { settingAnchor } from '@/lib/settings-search';
import { toast } from '@/lib/toast';

const COPIED_MS = 1_500;

function InstallId({ id }: { id: string }) {
  const [isCopied, setIsCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return undefined;
    const timer = setTimeout(() => setIsCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const copy = (): void => void navigator.clipboard.writeText(id).then(() => setIsCopied(true), (err: Error) => toast.error(err.message));
  const label = t(isCopied ? 'settings.telemetry.id.copied' : 'settings.telemetry.id.copy');
  return (
    <div className="flex items-center gap-1">
      <span className="font-mono text-[13px] [overflow-wrap:anywhere]">{id}</span>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={copy}>{isCopied ? <CheckIcon /> : <CopyIcon />}</Button>
    </div>
  );
}

interface TelemetryIdProps { installId?: string; onErase(): Promise<void> }

function DeleteDialog({ installId, onErase }: TelemetryIdProps) {
  const [hasFailed, setHasFailed] = useState(false);
  const erase = async (): Promise<void> => {
    setHasFailed(false);
    await onErase().catch((err: Error) => {
      setHasFailed(true);
      throw err; // holds the dialog open
    });
  };
  const [before, after] = t('settings.telemetry.delete.received').split('{policy}');
  return (
    // mod: a bare Enter is the focused button's, so Enter on copy copies the id instead of deleting it
    <DialogBase primaryKey="mod"
      title={t('settings.telemetry.delete.title')} error={hasFailed ? t('settings.telemetry.delete.failed') : undefined} onOpenChange={() => setHasFailed(false)}
      primary={{ label: t('settings.telemetry.delete.confirm'), onConfirm: erase }}
      trigger={<Button type="button" variant="outline" size="sm">{t('settings.telemetry.delete')}</Button>}
    >
      <p className="text-sm">{t('settings.telemetry.delete.text')}</p>
      {installId !== undefined && <><p className="text-muted-foreground text-sm">{before}<PolicyLink className="text-sm" />{after}</p><InstallId id={installId} /></>}
    </DialogBase>
  );
}

/** The id's row; with a history and no id (its file was lost) only the deletion. */
export function TelemetryId({ installId, onErase }: TelemetryIdProps) {
  return (
    <div id={settingAnchor('settings.telemetry.id')} className="flex items-start gap-3 border-t pt-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {installId !== undefined && (
          <>
            <span className="text-sm">{t('settings.telemetry.id')}</span>
            <InstallId id={installId} />
            <p className="text-muted-foreground text-xs">{t('settings.telemetry.id.hint')}</p>
          </>
        )}
      </div>
      <DeleteDialog installId={installId} onErase={onErase} />
    </div>
  );
}
