import { CheckIcon, ChevronRightIcon, CopyIcon, ExternalLinkIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReportAttachments } from '../../types.js';
import { DialogBase } from '@/components/DialogBase';
import { SEGMENT } from '@/components/StartFields';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { type MessageKey, t } from '@/i18n';
import { postJson } from '@/lib/api';
import { closeReport, type ReportPrefill, useOpenReport } from '@/lib/report-store';
import { environmentLine, errorLine, errorParts, errorText, issueUrl, REPORT_REPOSITORY, type ReportAttach, type ReportForm, type ReportKind, reportText } from '@/lib/report-text';
import { toast } from '@/lib/toast';

const HINT = 'text-muted-foreground text-xs';
const KINDS: readonly ReportKind[] = ['problem', 'suggestion'];
const KIND_LABEL: Record<ReportKind, MessageKey> = { problem: 'report.problem', suggestion: 'report.suggestion' };
const DESCRIPTION: Record<ReportKind, { label: MessageKey; placeholder: MessageKey }> = {
  problem: { label: 'report.happened', placeholder: 'report.happenedPlaceholder' },
  suggestion: { label: 'report.suggest', placeholder: 'report.suggestPlaceholder' },
};

// POST /report once per open (decision 4), with the toast's text when a toast opened the dialog: the server masks it with the log. The
// route logs its own failure and the UI logs nothing (#461's rule): a failed read leaves the version, OS, log and error rows out
function useReportRead(prefill: ReportPrefill | undefined): ReportAttachments | undefined {
  const [attachments, setAttachments] = useState<ReportAttachments>();
  useEffect(() => {
    let isLive = true;
    const body = prefill === undefined ? {} : { error: errorText(prefill.title, prefill.description) };
    postJson<ReportAttachments>('/report', body).then((read) => { if (isLive) setAttachments(read); }, () => undefined);
    return () => { isLive = false; };
  }, [prefill]);
  return attachments;
}

// decision 13: a refusal toasts with no report action, since the toast must not offer to report its own failure, and no copy button, since the
// clipboard just refused; it rejects so the dialog stays
async function copyReport(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    toast.error(t('report.copyFailed'), { action: null, cancel: null });
    throw err;
  }
}

// The form, the rows and the preview's edit (decision 8): until edited, the preview follows the form; once edited, it is the report. A
// toast's text reaches the title, the description and the error row only as POST /report masked it (decision 4); a field typed into
// meanwhile keeps what the user typed
function useReportDraft(prefill: ReportPrefill | undefined) {
  const [kind, setKind] = useState<ReportKind>('problem');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [attach, setAttach] = useState<ReportAttach>({ error: prefill !== undefined, environment: true, log: true });
  const [edited, setEdited] = useState<string>();
  const attachments = useReportRead(prefill);
  useEffect(() => {
    if (attachments?.error === undefined) return;
    const parts = errorParts(attachments.error);
    setTitle((typed) => (typed === '' ? parts.title : typed));
    setDescription((typed) => (typed === '' ? parts.description : typed));
  }, [attachments]);
  const error = prefill === undefined || attachments?.error === undefined ? {} : { error: { text: attachments.error, at: prefill.at } };
  const form: ReportForm = { kind, title, description, ...error };
  return { form, attach, attachments, isEdited: edited !== undefined, text: edited ?? reportText(form, attachments, attach), setKind, setTitle, setDescription, setAttach, setEdited };
}
type ReportDraft = ReturnType<typeof useReportDraft>;

function ReportFields({ draft }: { draft: ReportDraft }) {
  const { kind, title, description } = draft.form;
  const { label, placeholder } = DESCRIPTION[kind];
  return (
    <>
      <ToggleGroup type="single" aria-label={t('report.type')} value={kind} onValueChange={(v) => { if (v) draft.setKind(v as ReportKind); }} className="w-full gap-0.5 bg-muted p-0.5">
        {KINDS.map((k) => <ToggleGroupItem key={k} value={k} className={SEGMENT}>{t(KIND_LABEL[k])}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="report-title">{t('report.titleLabel')}</Label>
        <Input id="report-title" value={title} placeholder={t('report.titlePlaceholder')} onChange={(e) => draft.setTitle(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="report-description">{t(label)}</Label>
        <Textarea id="report-description" rows={4} value={description} placeholder={t(placeholder)} onChange={(e) => draft.setDescription(e.target.value)} />
        {kind === 'problem' && <span className={HINT}>{t('report.stepsHint')}</span>}
      </div>
    </>
  );
}

interface AttachRowProps { label: string; meta: string; isChecked: boolean; onChange(isChecked: boolean): void }

function AttachRow({ label, meta, isChecked, onChange }: AttachRowProps) {
  return (
    <label className="flex items-center gap-2 px-3 py-2 text-[13px]">
      <input type="checkbox" checked={isChecked} onChange={(e) => onChange(e.target.checked)} />
      <span className="font-medium">{label}</span>
      <span className="ml-auto truncate text-muted-foreground text-xs">{meta}</span>
    </label>
  );
}

// The error row only for a problem opened from a toast (the screen's data-tipo) and once POST /report masked its text; the other two once it answered
function AttachList({ draft }: { draft: ReportDraft }) {
  const { form, attach, attachments } = draft;
  const set = (key: keyof ReportAttach) => (isChecked: boolean): void => draft.setAttach({ ...attach, [key]: isChecked });
  return (
    <div className="flex flex-col divide-y divide-border rounded-md border border-border">
      {form.kind === 'problem' && form.error && <AttachRow label={t('report.attach.error')} meta={errorLine(form.error)} isChecked={attach.error} onChange={set('error')} />}
      {attachments && <AttachRow label={t('report.attach.environment')} meta={environmentLine(attachments)} isChecked={attach.environment} onChange={set('environment')} />}
      {attachments && <AttachRow label={t('report.attach.log')} meta={t('report.attach.logMeta')} isChecked={attach.log} onChange={set('log')} />}
    </div>
  );
}

function Preview({ text, onEdit }: { text: string; onEdit(text: string): void }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)} className="flex items-center gap-1 self-start text-muted-foreground text-xs hover:text-foreground">
        <ChevronRightIcon aria-hidden="true" className={`size-3 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
        {t('report.preview')}
      </button>
      {isOpen && (
        <>
          <Textarea aria-label={t('report.previewLabel')} spellCheck={false} value={text} onChange={(e) => onEdit(e.target.value)} className="max-h-64 font-mono text-xs" />
          <span className={HINT}>{t('report.previewHint')}</span>
        </>
      )}
    </div>
  );
}

/** The "Report a problem" dialog (#736): the form, the attachments and the editable preview; open on GitHub copies the report, opens the
 * prefilled new-issue form and closes with the clipboard toast (decision 9). */
export function ReportDialog({ prefill, onClose }: { prefill?: ReportPrefill; onClose(): void }) {
  const draft = useReportDraft(prefill);
  const [isCopied, setIsCopied] = useState(false);
  const hasTitle = draft.form.title.trim() !== '';
  const openOnGithub = async (): Promise<void> => {
    const { text } = draft; // the text copied now is the one "copy again" copies, whatever the form becomes
    await copyReport(text);
    // decision 8: an edited preview is the report, so the form's description stays out of the URL; the clipboard carries the edit
    const form = draft.isEdited ? { ...draft.form, description: '' } : draft.form;
    window.open(issueUrl(form, draft.attachments, draft.attach), '_blank', 'noopener');
    toast(t('report.done.title'), { description: t('report.done.body'), action: { label: t('report.copyAgain'), onClick: () => { copyReport(text).catch(() => undefined); } } });
  };
  return (
    <DialogBase
      open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }} size="md" primaryKey="mod"
      title={t('report.title')} context={t('report.context', { repo: REPORT_REPOSITORY })} footerNote={hasTitle ? undefined : t('report.needsTitle')}
      secondary={{ label: <>{isCopied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}{t(isCopied ? 'report.copied' : 'report.copy')}</>, staysOpen: true, onConfirm: () => copyReport(draft.text).then(() => setIsCopied(true)) }}
      primary={{ label: <><ExternalLinkIcon aria-hidden="true" />{t('report.open')}</>, disabled: !hasTitle, onConfirm: openOnGithub }}
    >
      <div className="flex flex-col gap-4">
        <ReportFields draft={draft} />
        <div className="flex flex-col gap-1.5">
          <span className="font-medium text-[13px]">{t('report.attach')}</span>
          <AttachList draft={draft} />
          <Preview text={draft.text} onEdit={draft.setEdited} />
        </div>
        <p className="flex gap-2 text-muted-foreground text-xs"><CopyIcon aria-hidden="true" className="size-3.5 shrink-0" />{t('report.clip')}</p>
      </div>
    </DialogBase>
  );
}

/** This window's report dialog (#736, decision 3), mounted once in App and DetachedWindow and opened through the store; a new key per open,
 * so cancel or × keeps nothing (decision 14). */
export function ReportHost() {
  const open = useOpenReport();
  return open === undefined ? null : <ReportDialog key={open.key} prefill={open.prefill} onClose={closeReport} />;
}
