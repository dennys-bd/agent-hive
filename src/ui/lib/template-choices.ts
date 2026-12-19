import { DURATION } from '../../tasks.js';
import { type TemplateId, type TemplateOptions, type TemplateSource, templateStages } from '../../flow-templates.js';
import { currentLanguage, LOCALE, t } from '../i18n.js';
import type { SourceFields } from '../../types.js';

// What the template dialog judges (#368), in Settings and in the tour: pure, so node:test covers it.

/** A row of the catalog: a template, or Settings' empty flow. */
export type CatalogPick = TemplateId | 'blank';
/** A source as the dialog shows it: its row id, its name, what it can do, its board's columns, and why they could not be read. */
export interface TemplateSourceRow { id: string; name: string; type: SourceFields['type']; columns: readonly string[]; error?: string }
/** What holds the primary button: Done's delay, and the sources no stage of the template reads, by row id. */
export interface TemplateProblems { isAfterBad: boolean; silent: string[] }

/** Done's delay as typed: nothing, or a number and a unit. */
export const isDelay = (text: string): boolean => text.trim() === '' || DURATION.test(text.trim());

const NONE: TemplateProblems = { isAfterBad: false, silent: [] };

/** `fed`: the row ids another flow already reads; undefined when the template is added beside the others, where no source has to be read. The delay
 * counts only while Done deletes the activity. */
export function templateProblems(pick: CatalogPick, options: TemplateOptions, fed: readonly string[] | undefined): TemplateProblems {
  if (pick === 'blank') return NONE;
  const present = templateStages(pick, options);
  const isRead = ({ columns }: TemplateSource): boolean => present.some((stage) => (columns[stage]?.from.length ?? 0) > 0);
  return {
    isAfterBad: options.done === 'delete' && !isDelay(options.after),
    silent: fed === undefined ? [] : Object.entries(options.sources).filter(([id, source]) => !fed.includes(id) && !isRead(source)).map(([id]) => id),
  };
}

/** Why the primary button is held, in the footer, since the field at fault can be out of sight; '' when nothing does. */
export function heldText({ isAfterBad, silent }: TemplateProblems, rows: readonly TemplateSourceRow[]): string {
  const names = rows.filter((row) => silent.includes(row.id)).map((row) => row.name);
  const list = new Intl.ListFormat(LOCALE[currentLanguage()], { type: 'conjunction' }).format(names);
  return [
    ...(isAfterBad ? [t('template.held.after')] : []),
    ...(names.length === 0 ? [] : [t(names.length === 1 ? 'template.held.source' : 'template.held.sources', { list })]),
  ].join(' · ');
}

/** The choices with each invalid value back to its last valid one (#368), what skipping the tour applies; `valid` are the last choices with no
 * problem, taken whole when a switch, not a column, is what left a source unread. */
export function withValidValues(pick: CatalogPick, options: TemplateOptions, valid: TemplateOptions, fed: readonly string[]): TemplateOptions {
  const { isAfterBad, silent } = templateProblems(pick, options, fed);
  const back: TemplateOptions = {
    ...options, after: isAfterBad ? valid.after : options.after,
    sources: Object.fromEntries(Object.entries(options.sources).map(([id, source]) => [id, silent.includes(id) ? valid.sources[id] ?? source : source])),
  };
  return templateProblems(pick, back, fed).silent.length === 0 ? back : valid;
}
