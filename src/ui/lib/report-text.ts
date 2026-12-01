// The report a user sends (#736): its text, built from the form and POST /report's answer, and the new-issue URL it opens. Pure, so both are
// tested without the DOM. The headings are English in both languages: the issue lands in an English repository (spec decision 7).
import type { ReportAttachments } from '../../types.js';

export type ReportKind = 'problem' | 'suggestion';
/** The error a toast attached (decision 1): its text and when it fired, HH:MM:SS. */
export interface ReportError { text: string; at: string }
export interface ReportForm { kind: ReportKind; title: string; description: string; error?: ReportError }
/** Which attachment rows are checked. */
export interface ReportAttach { error: boolean; environment: boolean; log: boolean }

/** Where every report goes (decision 12): one upstream, not a setting. */
export const REPORT_REPOSITORY = 'dennys-bd/agent-hive';
const NEW_ISSUE = `https://github.com/${REPORT_REPOSITORY}/issues/new`;
const FENCE = '```';
/** The most of the description the URL carries: GitHub refuses a URL past about 8 KB; the clipboard keeps the whole text. */
export const URL_DESCRIPTION_MAX = 6000;
const HEADING: Record<ReportKind, string> = { problem: 'What happened', suggestion: 'What you suggest' };
// decision 10: GitHub's issue forms prefill a field by its id; the log never goes in the URL, which holds about 8 KB
const ISSUE_FORM: Record<ReportKind, { template: string; label: string; field: string }> = {
  problem: { template: 'bug.yml', label: 'bug', field: 'actual' },
  suggestion: { template: 'enhancement.yml', label: 'enhancement', field: 'idea' },
};

/** What the dialog posts as POST /report's error (decision 4): the toast's title, then its description on the next line. ponytail: a title
 * with a line break of its own would split wrong on the way back; sonner's titles are one line. */
export const errorText = (title: string, description: string): string => (description === '' ? title : `${title}\n${description}`);

/** The masked error split back into the toast's title and description. */
export function errorParts(text: string): { title: string; description: string } {
  const at = text.indexOf('\n');
  return at < 0 ? { title: text, description: '' } : { title: text.slice(0, at), description: text.slice(at + 1) };
}

/** The error row's and section's one line: `<title>: <description> · <at>`, a multi-line description's breaks collapsed to spaces. */
export const errorLine = ({ text, at }: ReportError): string => `${text.replace(/\r?\n/, ': ').replace(/\r?\n/g, ' ')} · ${at}`;
export const environmentLine = ({ version, os }: Pick<ReportAttachments, 'version' | 'os'>): string => `Agent Hive ${version} · ${os}`;

const section = (heading: string, body: string): string => `### ${heading}\n\n${body}`;
const hasError = (form: ReportForm, attach: ReportAttach): form is ReportForm & { error: ReportError } =>
  attach.error && form.kind === 'problem' && form.error !== undefined;

/** The report as the clipboard gets it (decision 7): an unchecked attachment drops its section. */
export function reportText(form: ReportForm, attachments: ReportAttachments | undefined, attach: ReportAttach): string {
  const sections = [
    `# ${form.title}`,
    section(HEADING[form.kind], form.description),
    ...(hasError(form, attach) ? [section('Error', errorLine(form.error))] : []),
    ...(attach.environment && attachments !== undefined ? [section('Environment', environmentLine(attachments))] : []),
    ...(attach.log && attachments !== undefined && attachments.log !== '' ? [section('Log (last 200 lines)', `${FENCE}text\n${attachments.log}\n${FENCE}`)] : []),
  ];
  return `${sections.join('\n\n')}\n`;
}

// An empty description leaves its field out: the dialog sends one once its preview was edited, so the form's text cannot leave behind it
const urlDescription = (field: string, description: string): Record<string, string> => {
  if (description === '') return {};
  return { [field]: description.length > URL_DESCRIPTION_MAX ? `${description.slice(0, URL_DESCRIPTION_MAX - 1)}…` : description };
};

/** The new-issue form of the report's type, prefilled (decisions 9, 10). */
export function issueUrl(form: ReportForm, attachments: ReportAttachments | undefined, attach: ReportAttach): string {
  const { template, label, field } = ISSUE_FORM[form.kind];
  const environment: Record<string, string> = attach.environment && attachments !== undefined ? { version: attachments.version, os: attachments.os } : {};
  const query = new URLSearchParams({ template, labels: label, title: form.title, ...urlDescription(field, form.description), ...environment });
  return `${NEW_ISSUE}?${query.toString()}`;
}
