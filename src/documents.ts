import { z } from 'zod';
import type { DocumentKind, Item } from './types.js';

// The one format of a brief and of a handoff (#1262): hive_handoff's fields are its schema, and the Hive writes the Markdown, so no skill or prompt
// describes one. The headings are English whatever the workspace's language; the text inside is the caller's. Pure.

const TEXTS = z.array(z.string());
/** hive_handoff's fields beside `kind`. All optional here: a call with the kind alone reads, and documentProblem says what a write misses. */
export const DOCUMENT_FIELDS = {
  goal: z.string().optional().describe('brief, designBrief: what the work is for'),
  in: TEXTS.optional().describe('brief, designBrief: what is in scope'),
  out: TEXTS.optional().describe('brief, designBrief: what is out of scope'),
  references: TEXTS.optional().describe('brief, designBrief: paths or links'),
  changed: z.array(z.object({ path: z.string(), what: z.string() })).optional().describe('design, systemDesign, handoff: each file and what changed in it'),
  verified: z.string().optional().describe('design, systemDesign, handoff: how it was verified'),
  decisions: z.array(z.object({ decision: z.string(), source: z.string().optional(), why: z.string().optional() })).optional()
    .describe('each decision, with source (who or what settled it) in a brief and why in a handoff'),
  open: TEXTS.optional().describe('what is still open'),
  sections: z.array(z.object({ heading: z.string(), text: z.string() })).optional().describe('any other section, after the ones above'),
};
export type DocumentFields = z.infer<z.ZodObject<typeof DOCUMENT_FIELDS>>;

/** A kind as a title names it. */
export const KIND_NAMES: Record<DocumentKind, string> = {
  brief: 'Brief', designBrief: 'Design brief', design: 'Design handoff', systemDesign: 'System design handoff', handoff: 'Handoff',
};
type Field = Exclude<keyof DocumentFields, 'sections'>;
const BRIEF_FIELDS: readonly Field[] = ['goal', 'in', 'out', 'decisions', 'open', 'references'];
const HANDOFF_FIELDS: readonly Field[] = ['changed', 'decisions', 'open', 'verified'];
const isBrief = (kind: DocumentKind): boolean => kind === 'brief' || kind === 'designBrief';
const isBlank = (value: unknown): boolean => value === undefined || (typeof value === 'string' && value.trim() === '');

/** Whether the call reads: the kind alone. */
export const isRead = (fields: DocumentFields): boolean => Object.values(fields).every((value) => value === undefined);

/** Why a write is refused: the fields of the other family, else the ones its own misses; undefined when it can be saved. */
export function documentProblem(kind: DocumentKind, fields: DocumentFields): string | undefined {
  const [own, other] = isBrief(kind) ? [BRIEF_FIELDS, HANDOFF_FIELDS] : [HANDOFF_FIELDS, BRIEF_FIELDS];
  const foreign = other.filter((name) => !own.includes(name) && fields[name] !== undefined);
  if (foreign.length > 0) return `${kind} does not take: ${foreign.join(', ')}`;
  const reason = isBrief(kind) ? 'source' : 'why';
  const missing = [
    ...own.filter((name) => isBlank(fields[name])),
    ...((fields.decisions ?? []).some((d) => isBlank(d[reason])) ? [`decisions[].${reason}`] : []),
  ];
  return missing.length === 0 ? undefined : `${kind} is missing: ${missing.join(', ')}`;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
const entry = (text: string): string => `- ${text.trim().replace(/\r?\n/g, '\n  ')}`; // a text of several lines stays inside its item
const listed = (texts: readonly string[]): string => (texts.length === 0 ? 'none' : texts.map(entry).join('\n'));

function briefParts(fields: DocumentFields): [string, string][] {
  return [
    ['Goal', (fields.goal ?? '').trim()],
    ['In', listed(fields.in ?? [])],
    ['Out', listed(fields.out ?? [])],
    ['Decisions', listed((fields.decisions ?? []).map((d) => `${d.decision} (${d.source ?? ''})`))],
    ['Open points', listed(fields.open ?? [])],
    ['References', listed(fields.references ?? [])],
  ];
}

function handoffParts(fields: DocumentFields): [string, string][] {
  return [
    ['What changed', listed((fields.changed ?? []).map((c) => `\`${c.path}\`: ${c.what}`))],
    ['Decisions', listed((fields.decisions ?? []).map((d) => `${d.decision}: ${d.why ?? ''}`))],
    ['Open', listed(fields.open ?? [])],
    ['How it was verified', (fields.verified ?? '').trim()],
  ];
}

/** The document as Markdown, its fields already checked by documentProblem. A task created in the Hive has no id a reader could follow. */
export function renderDocument(kind: DocumentKind, fields: DocumentFields, item: Pick<Item, 'id' | 'title' | 'source'>): string {
  const id = item.source === undefined ? '' : ` (#${item.id})`;
  const parts: [string, string][] = [
    ...(isBrief(kind) ? briefParts(fields) : handoffParts(fields)),
    ...(fields.sections ?? []).map((s): [string, string] => [oneLine(s.heading), s.text.trim()]),
  ];
  return `## ${KIND_NAMES[kind]}: ${oneLine(item.title)}${id}\n\n${parts.map(([heading, text]) => `### ${heading}\n\n${text}\n`).join('\n')}`;
}
