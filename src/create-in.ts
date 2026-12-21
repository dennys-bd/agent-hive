// The four rules of comb.createIn (#846), shared by the parser (config.ts, which words them for the file) and the settings form (which shows
// them through t()), the way branchProblem is shared.
import { HIVE_SOURCE } from './tasks.js';
import type { SourceFields } from './types.js';

/** What the predicate reads of a source (#811): its type and, for GitHub, the repository new issues go to. */
export interface CreateCandidate { type: SourceFields['type']; repository?: string }
export type CanCreate = (source: CreateCandidate) => boolean;

/** Whether a source can take new tasks (#811): one case per type, so the parser, the form, the create and the UI ask the same question.
 * No default: a new SourceFields member fails to compile here until it says how it creates. */
export function canCreate(source: CreateCandidate): boolean {
  switch (source.type) {
    case 'github': return source.repository !== undefined;
    case 'jira': return true; // #831: a Jira source always has its project
    case 'clickup': return true; // #1259: a ClickUp source creates in its createList
  }
}

export type CreateInProblem =
  | 'settings.error.hiveSource.noSource' | 'settings.error.createIn.hiveOff' | 'settings.error.createIn.unknown' | 'settings.error.createIn.cannotCreate';

export interface CreateInFields { hiveSource: boolean; createIn: string; sources: readonly (CreateCandidate & { name: string })[] }

/** The first rule `fields` break, or undefined: hive off needs a source; createIn is hive while it is on, or a source canCreate accepts (#811). */
export function createInProblem({ hiveSource, createIn, sources }: CreateInFields, can: CanCreate = canCreate): CreateInProblem | undefined {
  if (!hiveSource && sources.length === 0) return 'settings.error.hiveSource.noSource';
  if (createIn === HIVE_SOURCE) return hiveSource ? undefined : 'settings.error.createIn.hiveOff';
  const source = sources.find((s) => s.name === createIn);
  if (source === undefined) return 'settings.error.createIn.unknown';
  return can(source) ? undefined : 'settings.error.createIn.cannotCreate';
}

// A flag of a Record per type, false for a type the Record lacks (a test's cast type)
const flagOf = (flags: Record<SourceFields['type'], boolean>, type: string): boolean => Object.hasOwn(flags, type) && flags[type as SourceFields['type']];

/** Which types have issue types (#831): a Record, as NO_CREATE_REASON is, so a new type has to say. GitHub's org issue types are a field of
 * the fields panel (#686), not a create input. */
const HAS_ISSUE_TYPES: Record<SourceFields['type'], boolean> = { github: false, jira: true, clickup: false };
/** Whether a create may name an issue type. */
export const hasIssueTypes = (type: string): boolean => flagOf(HAS_ISSUE_TYPES, type);

/** Which types' tasks nest under a parent (#1259): ClickUp's do with no issue types, so the parent is its own question. */
const TAKES_PARENT: Record<SourceFields['type'], boolean> = { github: false, jira: true, clickup: true };
/** Whether a create may name a parent. */
export const takesParent = (type: string): boolean => flagOf(TAKES_PARENT, type);

/** Which types' new tasks can be off the Project (#1259): only a GitHub issue; a Jira issue and a ClickUp task always have a status. */
const LEAVES_PROJECT: Record<SourceFields['type'], boolean> = { github: true, jira: false, clickup: false };
/** Whether the create dialog offers "off the Project" for the type. */
export const canLeaveProject = (type: string): boolean => flagOf(LEAVES_PROJECT, type);

const SOURCE_TYPE_NAMES: Record<SourceFields['type'], string> = { github: 'GitHub', jira: 'Jira', clickup: 'ClickUp' };
/** A type's name in a hive.log line (#831); "the source" for no type or one the Record lacks. */
export const sourceTypeName = (type: string | undefined): string =>
  (type !== undefined && Object.hasOwn(SOURCE_TYPE_NAMES, type) ? SOURCE_TYPE_NAMES[type as SourceFields['type']] : 'the source');
