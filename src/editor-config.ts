import { checkersOf, isCheckerId } from './checkers.js';
import { formattersOf, isCustomName, isExtension, isFormatterId, normalizeExtension } from './formatters.js';
import { isLanguageId, languageDef } from './languages.js';
import { type ConfigProblem, type ConfigProblemName, isProblem, problem } from './reason.js';
import {
  CHECKER_IDS, type CheckerId, type CustomFormatter, type EditorConfig, FORMATTER_IDS, type FormatterId, LANGUAGE_IDS, type LanguageConfig, type LanguageFormatter,
  type LanguageId, type WorkspaceScope,
} from './types.js';

// hive.config.json's editor (#780), checked the same on boot and on POST /settings. A problem is a `ConfigProblem` naming its key. Pure, as formatters.ts is. Every object is rebuilt, so a stray key never reaches the config.

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((x) => typeof x === 'string');

// "all", or names of this config's workspaces, each once
function parseScope(raw: unknown, field: string, workspaces: readonly string[]): WorkspaceScope | ConfigProblem {
  if (raw === 'all') return 'all';
  if (!isStrings(raw)) return problem('editorScope', { field });
  const unknown = raw.find((name) => !workspaces.includes(name));
  if (unknown !== undefined) return problem('editorScopeUnknown', { field, workspace: unknown });
  const twice = raw.find((name, i) => raw.indexOf(name) !== i);
  return twice === undefined ? [...raw] : problem('editorScopeTwice', { field, workspace: twice });
}

function parseFormatOnSave(raw: unknown, workspaces: readonly string[]): EditorConfig['formatOnSave'] | ConfigProblem {
  const key = 'editor.formatOnSave';
  if (!isRecord(raw) || typeof raw.enabled !== 'boolean') return problem('editorOnSave', { field: key });
  const scope = parseScope(raw.workspaces, `${key}.workspaces`, workspaces);
  return isProblem(scope) ? scope : { enabled: raw.enabled, workspaces: scope };
}

function parseFormatter(raw: unknown, key: string, workspaces: readonly string[]): LanguageFormatter | ConfigProblem {
  if (!isRecord(raw) || typeof raw.enabled !== 'boolean' || !isStrings(raw.args)) return problem('editorTool', { field: key });
  const scope = parseScope(raw.workspaces, `${key}.workspaces`, workspaces);
  return isProblem(scope) ? scope : { enabled: raw.enabled, args: [...raw.args], workspaces: scope };
}

// The ids a language's settings may name and its refusals (#780, #782): formatters and checkers follow one rule
interface Catalog<T extends string> { ids: ConfigProblemName; unknown: ConfigProblemName; language: ConfigProblemName; known: readonly string[]; isId(id: string): id is T; serves(id: T): boolean }
const formatterCatalog = (language: LanguageId): Catalog<FormatterId> => ({
  ids: 'formatterIds', unknown: 'formatterUnknown', language: 'formatterLanguage', known: FORMATTER_IDS, isId: isFormatterId, serves: (id) => formattersOf(language).includes(id),
});
const checkerCatalog = (language: LanguageId): Catalog<CheckerId> => ({
  ids: 'checkerIds', unknown: 'checkerUnknown', language: 'checkerLanguage', known: CHECKER_IDS, isId: isCheckerId, serves: (id) => checkersOf(language).some((def) => def.id === id),
});

// Supported ids only, each one that serves the language, each a formatter's setting (a checker's has the same shape)
function parseSettings<T extends string>(raw: unknown, key: string, language: LanguageId, catalog: Catalog<T>, workspaces: readonly string[]): Partial<Record<T, LanguageFormatter>> | ConfigProblem {
  if (!isRecord(raw)) return problem(catalog.ids, { field: key });
  const parsed: [string, LanguageFormatter][] = [];
  for (const [id, entry] of Object.entries(raw)) {
    if (!catalog.isId(id)) return problem(catalog.unknown, { field: `${key}.${id}`, values: catalog.known.join(', ') });
    if (!catalog.serves(id)) return problem(catalog.language, { field: `${key}.${id}`, id, language });
    const setting = parseFormatter(entry, `${key}.${id}`, workspaces);
    if (isProblem(setting)) return setting;
    parsed.push([id, setting]);
  }
  return Object.fromEntries(parsed) as Partial<Record<T, LanguageFormatter>>;
}

function parseCustomEntry(raw: unknown, key: string, workspaces: readonly string[]): CustomFormatter | ConfigProblem {
  if (!isRecord(raw)) return problem('customFormatter', { field: key });
  if (typeof raw.name !== 'string' || !isCustomName(raw.name)) return problem('customName', { field: `${key}.name` });
  if (typeof raw.command !== 'string' || raw.command.trim() === '') return problem('customCommand', { field: `${key}.command` });
  const extensions = isStrings(raw.extensions) ? raw.extensions.map(normalizeExtension) : [];
  if (extensions.length === 0 || !extensions.every(isExtension)) return problem('customExtensions', { field: `${key}.extensions` });
  const scope = parseScope(raw.workspaces, `${key}.workspaces`, workspaces);
  return isProblem(scope) ? scope : { name: raw.name, command: raw.command, extensions, workspaces: scope };
}

// Names unique within the language; two languages may share one
function parseCustom(raw: unknown, language: LanguageId, workspaces: readonly string[]): CustomFormatter[] | ConfigProblem {
  const key = `editor.languages.${language}.custom`;
  if (!Array.isArray(raw)) return problem('customList', { field: key });
  const parsed = raw.map((entry, i) => parseCustomEntry(entry, `${key}[${i}]`, workspaces));
  const found = parsed.find(isProblem);
  if (found !== undefined) return found;
  const custom = parsed as CustomFormatter[];
  const twice = custom.findIndex((c, i) => custom.findIndex((d) => d.name === c.name) !== i);
  return twice === -1 ? custom : problem('customTwice', { field: `${key}[${twice}].name` });
}

function parseServer(raw: unknown, language: LanguageId, workspaces: readonly string[]): LanguageConfig['server'] | ConfigProblem {
  const key = `editor.languages.${language}.server`;
  if (languageDef(language).server === undefined) return problem('editorNoServer', { field: key, language });
  if (!isRecord(raw)) return problem('editorServer', { field: key });
  const scope = parseScope(raw.workspaces, `${key}.workspaces`, workspaces);
  return isProblem(scope) ? scope : { workspaces: scope };
}

function parseLanguage(id: LanguageId, raw: unknown, workspaces: readonly string[]): LanguageConfig | ConfigProblem {
  const at = `editor.languages.${id}`;
  if (!isRecord(raw)) return problem('editorLanguage', { field: at });
  const server = raw.server === undefined ? undefined : parseServer(raw.server, id, workspaces);
  if (isProblem(server)) return server;
  const formatters = raw.formatters === undefined ? undefined : parseSettings(raw.formatters, `${at}.formatters`, id, formatterCatalog(id), workspaces);
  if (isProblem(formatters)) return formatters;
  const custom = raw.custom === undefined ? undefined : parseCustom(raw.custom, id, workspaces);
  if (isProblem(custom)) return custom;
  const checkers = raw.checkers === undefined ? undefined : parseSettings(raw.checkers, `${at}.checkers`, id, checkerCatalog(id), workspaces);
  if (isProblem(checkers)) return checkers;
  return { ...(server ? { server } : {}), ...(formatters ? { formatters } : {}), ...(custom ? { custom } : {}), ...(checkers ? { checkers } : {}) };
}

function parseLanguages(raw: unknown, workspaces: readonly string[]): EditorConfig['languages'] | ConfigProblem {
  if (!isRecord(raw)) return problem('editorLanguages', { field: 'editor.languages' });
  const parsed: [LanguageId, LanguageConfig][] = [];
  for (const [id, entry] of Object.entries(raw)) {
    if (!isLanguageId(id)) return problem('editorLanguageUnknown', { field: `editor.languages.${id}`, values: LANGUAGE_IDS.join(', ') });
    const language = parseLanguage(id, entry, workspaces);
    if (isProblem(language)) return language;
    parsed.push([id, language]);
  }
  return Object.fromEntries(parsed);
}

/** The raw editor config (#780) against the Comb's workspace names, or the first problem as a `ConfigProblem`. Required, no default. */
export function parseEditorConfig(raw: unknown, workspaces: readonly string[]): EditorConfig | ConfigProblem {
  if (raw === undefined) return problem('editorRequired', { field: 'editor' });
  if (!isRecord(raw)) return problem('editorObject', { field: 'editor' });
  const formatOnSave = parseFormatOnSave(raw.formatOnSave, workspaces);
  if (isProblem(formatOnSave)) return formatOnSave;
  const languages = parseLanguages(raw.languages, workspaces);
  return isProblem(languages) ? languages : { formatOnSave, languages };
}
