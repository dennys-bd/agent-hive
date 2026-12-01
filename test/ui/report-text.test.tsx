import { expect, test } from 'vitest';
import { errorLine, errorParts, errorText, issueUrl, type ReportAttach, type ReportForm, reportText, URL_DESCRIPTION_MAX } from '@/lib/report-text';
import type { ReportAttachments } from '../../src/types';

const FENCE = '```';
const PROBLEM: ReportForm = { kind: 'problem', title: 'Session does not start', description: 'I clicked new session.', error: { text: 'Could not start\nspawn claude ENOENT in <path>', at: '14:32:08' } };
const SUGGESTION: ReportForm = { kind: 'suggestion', title: 'More themes', description: 'A light one.' };
const ATTACHMENTS: ReportAttachments = { version: '0.1.0', os: 'macOS 15.1 · arm64', log: 'INFO <workspace-1> ready\nERROR spawn claude ENOENT' };
const ALL: ReportAttach = { error: true, environment: true, log: true };
const NONE: ReportAttach = { error: false, environment: false, log: false };

test('a problem with every attachment: title, what happened, error, environment and the log in a text fence (#736)', () => {
  expect(reportText(PROBLEM, ATTACHMENTS, ALL)).toBe([
    '# Session does not start', '', '### What happened', '', 'I clicked new session.', '', '### Error', '', 'Could not start: spawn claude ENOENT in <path> · 14:32:08', '',
    '### Environment', '', 'Agent Hive 0.1.0 · macOS 15.1 · arm64', '', '### Log (last 200 lines)', '', `${FENCE}text`, 'INFO <workspace-1> ready',
    'ERROR spawn claude ENOENT', FENCE, '',
  ].join('\n'));
});

test('an unchecked attachment drops its section; a suggestion has no error section; an empty or unread log has none (#736)', () => {
  expect(reportText(PROBLEM, ATTACHMENTS, NONE)).toBe('# Session does not start\n\n### What happened\n\nI clicked new session.\n');
  expect(reportText({ ...SUGGESTION, error: PROBLEM.error }, ATTACHMENTS, { ...ALL, log: false })).toBe(
    '# More themes\n\n### What you suggest\n\nA light one.\n\n### Environment\n\nAgent Hive 0.1.0 · macOS 15.1 · arm64\n',
  );
  expect(reportText(PROBLEM, { ...ATTACHMENTS, log: '' }, { ...ALL, error: false })).not.toContain('### Log');
  expect(reportText(PROBLEM, undefined, ALL)).not.toMatch(/### (Environment|Log)/);
});

test('the error text the dialog posts, read back and written on one line: title and description, or the title alone (#736, decision 4)', () => {
  expect(errorText('Could not start', 'spawn claude ENOENT')).toBe('Could not start\nspawn claude ENOENT');
  expect(errorText('boom', '')).toBe('boom');
  expect(errorParts('Could not start\nspawn claude ENOENT\nat line 2')).toEqual({ title: 'Could not start', description: 'spawn claude ENOENT\nat line 2' });
  expect(errorParts('boom')).toEqual({ title: 'boom', description: '' });
  expect(errorLine({ text: 'boom', at: '09:00:00' })).toBe('boom · 09:00:00');
  expect(errorLine({ text: 'Could not start\nline one\r\nline two', at: '09:00:00' })).toBe('Could not start: line one line two · 09:00:00');
});

test('a problem\'s URL: bug.yml, the bug label, the title, the description in actual, version and os; never the log (#736)', () => {
  const url = new URL(issueUrl(PROBLEM, ATTACHMENTS, ALL));
  expect(`${url.origin}${url.pathname}`).toBe('https://github.com/dennys-bd/agent-hive/issues/new');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    template: 'bug.yml', labels: 'bug', title: 'Session does not start', actual: 'I clicked new session.', version: '0.1.0', os: 'macOS 15.1 · arm64',
  });
  expect(url.href).not.toContain('workspace-1');
});

test('a suggestion\'s URL: enhancement.yml, the enhancement label, the description in idea; an unchecked environment sends no version or os (#736)', () => {
  const url = new URL(issueUrl(SUGGESTION, ATTACHMENTS, { ...ALL, environment: false }));
  expect(Object.fromEntries(url.searchParams)).toEqual({ template: 'enhancement.yml', labels: 'enhancement', title: 'More themes', idea: 'A light one.' });
});

test('an empty description leaves its field out of the URL: an edited preview sends only through the clipboard (#736, decision 8)', () => {
  const url = new URL(issueUrl({ ...PROBLEM, description: '' }, ATTACHMENTS, ALL));
  expect(url.searchParams.has('actual')).toBe(false);
  expect(url.searchParams.get('title')).toBe('Session does not start');
});

test('a long description is capped in the URL with an ellipsis, since GitHub refuses a URL past about 8 KB (#736)', () => {
  const url = new URL(issueUrl({ ...PROBLEM, description: 'x'.repeat(URL_DESCRIPTION_MAX + 50) }, ATTACHMENTS, ALL));
  expect(url.searchParams.get('actual')).toBe(`${'x'.repeat(URL_DESCRIPTION_MAX - 1)}…`);
  expect(new URL(issueUrl({ ...PROBLEM, description: 'x'.repeat(URL_DESCRIPTION_MAX) }, ATTACHMENTS, ALL)).searchParams.get('actual')).toBe('x'.repeat(URL_DESCRIPTION_MAX));
});
