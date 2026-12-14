// Skill and agent templates (#310, node 1.1 of #309): the header, its variables and basedOn, the render for one workspace, the .liquid
// name. Node-free on purpose: the server's per-workspace render and the UI's preview must run the same code, so the only imports are
// liquidjs and yaml, which both ship browser builds.
import { Liquid, LiquidError } from 'liquidjs';
import { type Document, isMap, isNode, isScalar, LineCounter, type Pair, parseDocument, type YAMLError } from 'yaml';
import type { BuiltIns, VariableValue, Workspace } from './types.js';
import { GITLAB_HOST } from './repo-host.js';
import { hasTier, readTier, type TemplateTier } from './template-tier.js';

// #621: the config holds it now; template-edit.ts and the editor still import it from here
export type { BuiltIns, VariableValue };

export type VariableKind = 'text' | 'list' | 'boolean';

export interface TemplateVariable {
  name: string;
  kind: VariableKind;
  values?: string[]; // list only
  default: VariableValue; // null when absent
  required: boolean;
  workspaces: Record<string, VariableValue>;
  line: number; // the declaration's key
}

export interface BasedOn {
  name: string;
  repo: string;
  ref: string;
  license: string;
  url: string;
}

export interface TemplateError {
  line: number;
  message: string;
  variable?: string;
}

// Not exported: only this module reads a parse's source, so no caller can pair a text with another text's header.
const SOURCE = Symbol('source');

export interface ParsedTemplate {
  header: Record<string, unknown>;
  body: string;
  bodyLine: number;
  variables: TemplateVariable[];
  basedOn?: BasedOn[]; // #338: one origin or a list in the header, always a list here
  tier?: TemplateTier; // #1131: a valid tier: key only; a bad value is an error instead
  errors: TemplateError[];
  /** The text as given and its header's Document: a render answers the text untouched, or drops keys without parsing again. */
  readonly [SOURCE]: { text: string; doc: Document.Parsed };
}

export type RenderResult = { ok: true; text: string } | { ok: false; errors: TemplateError[] };

const FENCE = '---';
const HEADER_FIRST_LINE = 2; // the header starts right under the opening fence
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The names the Hive renders into every template (#742, decision 6; gitlabHosts #1044): their one source is the config, so a declaration or a
 * workspace value under one of them would shadow it. */
export const BUILT_INS = ['workspace', 'fork', 'baseBranch', 'nestedRepos', 'gitlabHosts'] as const;
const isBuiltIn = (name: string): boolean => (BUILT_INS as readonly string[]).includes(name);
/** A render no workspace owns (#742, decision 7): no fork, no base branch, no nested repo; gitlab.com is GitLab for every render (#1044). */
export const NO_BUILT_INS: BuiltIns = { fork: null, baseBranch: null, nestedRepos: [], gitlabHosts: [GITLAB_HOST] };
const DECLARATION_KEYS = ['type', 'values', 'default', 'required', 'workspaces'];
const BASED_ON_KEYS = ['name', 'repo', 'ref', 'license', 'url'];
const YAML_POSITION = / at line \d+, column \d+:?$/;
const LIQUID_MARK = /\{\{|\{%/;
const LIQUID_POSITION = /, line:(\d+), col:\d+/;
const LIQUID_SUFFIX = '.liquid';

// The render runs synchronously on the server's event loop, so a runaway loop in a template must fail as a render error, not block it.
const RENDER_LIMIT_MS = 1000;
const MEMORY_LIMIT = 1e7;
// templates: {} gives the engine an empty in-memory file system, so include, render and layout fail as render errors instead of
// reading the server's disk; the browser build behaves the same.
const engine = new Liquid({
  strictVariables: true,
  strictFilters: true,
  ownPropertyOnly: true,
  templates: {},
  renderLimit: RENDER_LIMIT_MS,
  memoryLimit: MEMORY_LIMIT,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isValueList = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string') && new Set(value).size === value.length;
const firstLine = (text: string): string => text.split('\n')[0];
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A name a template may declare (#310), which a workspace's variables take too (#621): VARIABLE_NAME, and never a built-in (#742). */
export const isVariableName = (name: string): boolean => VARIABLE_NAME.test(name) && !isBuiltIn(name);

// Claude Code's frontmatter rule: a header only when the first line is a fence, up to the next fence line. The body is a suffix of the
// text, so a render can keep the header's bytes when it removes nothing.
// Exported for the header edits of src/template-edit.ts (#311): one header reader, not two.
export function splitHeader(text: string): { header: string; body: string; bodyLine: number } {
  const lines = text.split('\n');
  const isFence = (line: string): boolean => line.trimEnd() === FENCE;
  const close = isFence(lines[0]) ? lines.findIndex((line, index) => index > 0 && isFence(line)) : -1;
  if (close < 0) return { header: '', body: text, bodyLine: 1 };
  // The trailing newline keeps a CRLF header's last value from ending in \r: yaml only strips \r before a line break.
  return { header: `${lines.slice(1, close).join('\n')}\n`, body: lines.slice(close + 1).join('\n'), bodyLine: close + 2 };
}

const headerLine = (lineCounter: LineCounter, node: unknown): number =>
  isNode(node) && node.range ? lineCounter.linePos(node.range[0]).line + HEADER_FIRST_LINE - 1 : HEADER_FIRST_LINE;

const topPair = (doc: Document.Parsed, key: string): Pair<unknown, unknown> | undefined =>
  isMap(doc.contents) ? doc.contents.items.find((pair) => isScalar(pair.key) && pair.key.value === key) : undefined;

// yaml's positions are the header's; the file line is one fence further down.
const yamlError = (err: YAMLError): TemplateError => ({
  line: (err.linePos?.[0].line ?? 1) + HEADER_FIRST_LINE - 1,
  message: firstLine(err.message).replace(YAML_POSITION, ''),
});

function headerData(doc: Document.Parsed): Record<string, unknown> | string {
  if (doc.contents === null) return {};
  if (!isMap(doc.contents)) return 'the header must be a YAML mapping';
  try {
    return doc.toJS() as Record<string, unknown>;
  } catch (err) {
    // toJS refuses an alias bomb (maxAliasCount), and a parse answers errors instead of throwing
    return `the header could not be read: ${messageOf(err)}`;
  }
}

function valueProblem(kind: VariableKind, values: string[], value: unknown): string | undefined {
  if (value === null) return undefined;
  if (kind === 'boolean') return typeof value === 'boolean' ? undefined : 'must be true or false';
  if (kind === 'list') return typeof value === 'string' && values.includes(value) ? undefined : `must be one of ${values.join(', ')}`;
  return typeof value === 'string' ? undefined : 'must be text';
}

function declarationProblem(raw: Record<string, unknown>): string | undefined {
  const unknownKey = Object.keys(raw).find((key) => !DECLARATION_KEYS.includes(key));
  if (unknownKey !== undefined) return `unknown key "${unknownKey}" (known: ${DECLARATION_KEYS.join(', ')})`;
  if (raw.type !== undefined && raw.type !== 'boolean') return 'type may only be boolean';
  if (raw.type === 'boolean' && raw.values !== undefined) return 'a boolean has no values';
  if (raw.values !== undefined && !isValueList(raw.values)) return 'values must be a non-empty list of distinct strings';
  if (raw.required !== undefined && typeof raw.required !== 'boolean') return 'required must be true or false';
  // required means each workspace sets it: a default would make it never missing
  if (raw.required === true && Object.hasOwn(raw, 'default')) return 'a required variable has no default';
  if (raw.workspaces !== undefined && !isRecord(raw.workspaces)) return 'workspaces must map a workspace to its value';
  return undefined;
}

// One declaration answers its first problem; every declaration of the header is still read.
function readVariable(name: string, line: number, raw: unknown): TemplateVariable | TemplateError {
  const fail = (problem: string): TemplateError => ({ line, variable: name, message: `variable "${name}": ${problem}` });
  if (!VARIABLE_NAME.test(name)) return fail('a name is a letter or _ followed by letters, digits or _');
  if (isBuiltIn(name)) return fail(`${name} is built in and cannot be declared`);
  if (!isRecord(raw)) return fail('a declaration is a mapping');
  const problem = declarationProblem(raw);
  if (problem !== undefined) return fail(problem);
  const kind: VariableKind = raw.type === 'boolean' ? 'boolean' : Array.isArray(raw.values) ? 'list' : 'text';
  const values = Array.isArray(raw.values) ? raw.values.map(String) : [];
  const fallback = raw.default ?? null; // an absent default is null: falsy in an if
  const workspaces = isRecord(raw.workspaces) ? raw.workspaces : {};
  const checked: [string, unknown][] = [
    ['default', fallback],
    ...Object.entries(workspaces).map(([workspace, value]): [string, unknown] => [`workspaces.${workspace}`, value]),
  ];
  for (const [where, value] of checked) {
    const wrong = valueProblem(kind, values, value);
    if (wrong !== undefined) return fail(`${where} ${wrong}`);
  }
  return {
    name,
    kind,
    ...(kind === 'list' ? { values } : {}),
    default: fallback as VariableValue,
    required: raw.required === true,
    workspaces: workspaces as Record<string, VariableValue>,
    line,
  };
}

function readVariables(doc: Document.Parsed, raw: unknown, lineCounter: LineCounter): Pick<ParsedTemplate, 'variables' | 'errors'> {
  const pair = topPair(doc, 'variables');
  if (pair === undefined) return { variables: [], errors: [] };
  if (!isMap(pair.value)) {
    return { variables: [], errors: [{ line: headerLine(lineCounter, pair.key), message: 'variables must be a mapping of declarations' }] };
  }
  const declared: Record<string, unknown> = isRecord(raw) ? raw : {};
  const read = pair.value.items.map((item) => {
    const name = String(isScalar(item.key) ? item.key.value : item.key);
    return readVariable(name, headerLine(lineCounter, item.key), declared[name]);
  });
  return {
    variables: read.filter((entry): entry is TemplateVariable => 'kind' in entry),
    errors: read.filter((entry): entry is TemplateError => !('kind' in entry)),
  };
}

const isOrigin = (raw: unknown): raw is BasedOn =>
  isRecord(raw) && Object.keys(raw).length === BASED_ON_KEYS.length && BASED_ON_KEYS.every((key) => typeof raw[key] === 'string');

// #338, decision 1: a port of two sources names both, so a list is accepted; one origin stays valid and becomes a one-entry list
function readBasedOn(raw: unknown, line: number): BasedOn[] | TemplateError {
  const list: unknown[] = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0 || !list.every(isOrigin)) {
    return { line, message: `basedOn must be { ${BASED_ON_KEYS.join(', ')} } or a list of them, each a string` };
  }
  return list.map((origin) => ({ ...origin }));
}

// #665: what an agent may do, in words no runner owns; the render writes Claude Code's tools line from it, Codex's role reads it as written
const CAPABILITIES = ['read', 'write', 'shell', 'dispatch'] as const;
type Capability = (typeof CAPABILITIES)[number];
const CAPABILITY_TOOLS: Record<Capability, readonly string[]> = {
  read: ['Read', 'Grep', 'Glob'],
  write: ['Write', 'Edit'],
  shell: ['Bash'],
  dispatch: ['Agent'],
};
const isCapability = (value: unknown): value is Capability => (CAPABILITIES as readonly unknown[]).includes(value);

/** Claude's tools line for a can: list (#665): the table's order, since a tools line's order means nothing to Claude Code and one order keeps
 * every delivery the same. */
export const toolsLine = (can: readonly unknown[]): string =>
  CAPABILITIES.filter((capability) => can.includes(capability)).flatMap((capability) => CAPABILITY_TOOLS[capability]).join(', ');

/** Whether the header says what the agent may do (#665). Exported for the plugin render, which delivers such an agent instead of copying it. */
export const hasCapabilities = (header: Record<string, unknown>): boolean => Object.hasOwn(header, 'can');

// A written tools: wins (#665): a user's own line may name a tool no capability gives, such as an MCP tool
// a blank tools: is no line: Claude would read it as every tool while Codex kept can:'s read-only role
const writtenTools = (header: Record<string, unknown>): boolean => typeof header.tools === 'string' ? header.tools.trim() !== '' : header.tools != null;
const needsTools = (header: Record<string, unknown>): boolean => hasCapabilities(header) && !writtenTools(header);

// An empty list would write an empty tools line, which Claude reads as every tool; an unknown word would silently drop one
function capabilityProblem(raw: unknown): string | undefined {
  const known = CAPABILITIES.join(', ');
  if (!Array.isArray(raw) || raw.length === 0) return `can must be a non-empty list out of ${known}`;
  const stranger: unknown = raw.find((item) => !isCapability(item));
  return stranger === undefined ? undefined : `unknown capability "${String(stranger)}" in can (known: ${known})`;
}

export function parseTemplate(text: string): ParsedTemplate {
  const { header, body, bodyLine } = splitHeader(text);
  const lineCounter = new LineCounter();
  const doc = parseDocument(header, { lineCounter });
  const blank: Omit<ParsedTemplate, 'errors'> = { header: {}, body, bodyLine, variables: [], [SOURCE]: { text, doc } };
  if (doc.errors.length > 0) return { ...blank, errors: doc.errors.map(yamlError) };
  const data = headerData(doc);
  if (typeof data === 'string') return { ...blank, errors: [{ line: HEADER_FIRST_LINE, message: data }] };
  const read = readVariables(doc, data.variables, lineCounter);
  const canProblem = hasCapabilities(data) ? capabilityProblem(data.can) : undefined;
  const canErrors = canProblem === undefined ? [] : [{ line: headerLine(lineCounter, topPair(doc, 'can')?.key), message: canProblem }];
  // #1131: a value outside the three refuses the file at the key's line, red in the lint as any parse error
  const tier = readTier(data, headerLine(lineCounter, topPair(doc, 'tier')?.key));
  const errors = tier !== undefined && 'message' in tier ? [...read.errors, ...canErrors, tier] : [...read.errors, ...canErrors];
  const { variables } = read;
  const parsed: ParsedTemplate = { ...blank, header: data, variables, errors, ...(tier === undefined || 'message' in tier ? {} : { tier }) };
  if (!Object.hasOwn(data, 'basedOn')) return parsed;
  const basedOn = readBasedOn(data.basedOn, headerLine(lineCounter, topPair(doc, 'basedOn')?.key));
  return Array.isArray(basedOn) ? { ...parsed, basedOn } : { ...parsed, errors: [...errors, basedOn] };
}

const hasLiquid = (body: string): boolean => LIQUID_MARK.test(body);
/** Whether the header holds what the delivery drops: variables or basedOn. Exported for the plugin render (#338, decision 10). */
export const hasDeclarations = (header: Record<string, unknown>): boolean =>
  Object.hasOwn(header, 'variables') || Object.hasOwn(header, 'basedOn');
// What makes a header delivered rather than kept byte for byte: declarations (#338), an agent's can: (#665), a tier (#1131)
const rewritesHeader = (header: Record<string, unknown>): boolean => hasDeclarations(header) || hasCapabilities(header) || hasTier(header);

/** The workspace a render is for (#621): its name, which is the `workspace` built-in, its values and the config's global values (#1173), and
 * the other built-ins read from its Settings (#742). src/fork.ts's renderWorkspaceOf builds it from the config; a render for no workspace
 * passes NO_BUILT_INS and `globals: {}`. */
export type RenderWorkspace = Pick<Workspace, 'name' | 'variables'> & { globals: Record<string, VariableValue>; builtIns: BuiltIns };
/** Where a variable's value comes from for a workspace (#621, decision 3; #1173 adds the global value). */
export type ValueSource = 'override' | 'workspace' | 'global' | 'default';

// #621 decision 3, #1173: first match wins, the template's own workspaces: entry, the workspace's value, the global value, the default; an
// explicit null is a value at each step
export function valueSource(variable: TemplateVariable, workspace: RenderWorkspace): ValueSource {
  if (Object.hasOwn(variable.workspaces, workspace.name)) return 'override';
  if (Object.hasOwn(workspace.variables, variable.name)) return 'workspace';
  return Object.hasOwn(workspace.globals, variable.name) ? 'global' : 'default';
}

export function valueFor(variable: TemplateVariable, workspace: RenderWorkspace): VariableValue {
  const source = valueSource(variable, workspace);
  if (source === 'override') return variable.workspaces[workspace.name];
  if (source === 'workspace') return workspace.variables[variable.name];
  return source === 'global' ? workspace.globals[variable.name] : variable.default;
}

/** Why a value read from the config (the workspace's, #621 decision 6, or the global one, #1173) does not hold for this declaration, or
 * undefined. The parse already checked the default and the template's own entries. */
export function workspaceValueProblem(variable: TemplateVariable, workspace: RenderWorkspace): string | undefined {
  const source = valueSource(variable, workspace);
  if (source !== 'workspace' && source !== 'global') return undefined;
  return valueProblem(variable.kind, variable.values ?? [], valueFor(variable, workspace));
}

const contextFor = (variables: TemplateVariable[], workspace: RenderWorkspace): Record<string, unknown> => ({
  ...Object.fromEntries(variables.map((variable) => [variable.name, valueFor(variable, workspace)])),
  ...workspace.builtIns,
  workspace: workspace.name,
});

// What refuses a workspace's whole render before Liquid runs, each at its declaration's line: a required variable with no value, then a
// workspace value the declaration cannot take (#621, decision 6), as the lint marks both red
function valueErrors(parsed: ParsedTemplate, workspace: RenderWorkspace): TemplateError[] {
  const missing = parsed.variables
    .filter((variable) => variable.required && valueFor(variable, workspace) === null)
    .map(({ name, line }) => ({ line, variable: name, message: `variable "${name}" is required and has no value for workspace "${workspace.name}"` }));
  const invalid = parsed.variables.flatMap((variable) => {
    const problem = workspaceValueProblem(variable, workspace);
    if (problem === undefined) return [];
    const whose = valueSource(variable, workspace) === 'global' ? `the global value, read by workspace "${workspace.name}",` : `the value of workspace "${workspace.name}"`;
    return [{ line: variable.line, variable: variable.name, message: `variable "${variable.name}": ${whose} ${problem}` }];
  });
  return [...missing, ...invalid];
}

// liquidjs counts lines in the body it rendered; the file line is bodyLine further down.
/** A Liquid error at its file line, without liquidjs' body-relative position; the lint (#312) reports a parse error the same way. */
export function liquidError(err: unknown, bodyLine: number): TemplateError {
  const message = firstLine(messageOf(err));
  const inMessage = LIQUID_POSITION.exec(message);
  const tokenLine = err instanceof LiquidError && err.token ? err.token.getPosition()[0] : 1;
  const line = inMessage ? Number(inMessage[1]) : tokenLine;
  return { line: bodyLine + line - 1, message: message.replace(LIQUID_POSITION, '') };
}

export function deliveredHeader(parsed: ParsedTemplate, model?: string): string {
  const { text, doc } = parsed[SOURCE];
  const addsTools = needsTools(parsed.header);
  const can = parsed.header.can;
  if (!rewritesHeader(parsed.header)) return text.slice(0, text.length - parsed.body.length);
  // the clone, never the parse: the same parse renders every workspace
  const delivered = doc.clone();
  delivered.delete('variables');
  delivered.delete('basedOn');
  // #665: Claude Code and Copilot read tools:, Codex's role reads can:, so the delivered file carries both
  // can: rewritten as a one-line flow list with no comment: Codex's reader parses that one line, so a block list or a trailing # comment
  // would read as no writing capability while Claude got the write tools
  if (Array.isArray(can)) delivered.set('can', delivered.createNode(can, { flow: true }));
  if (addsTools) delivered.set('tools', toolsLine(Array.isArray(can) ? can : []));
  // #1131: a tier replaces any written model with its own for this agent, or with none; the key itself never reaches a CLI
  if (hasTier(parsed.header)) for (const key of ['tier', 'model']) delivered.delete(key);
  if (hasTier(parsed.header) && model !== undefined) delivered.set('model', model);
  if (!isMap(delivered.contents) || delivered.contents.items.length === 0) return '';
  // lineWidth 0: yaml would otherwise refold long values at 80 columns; no flow padding: can: [read] stays on the one line Codex's reader
  // parses, as written; the line ending follows the source's
  const eol = text.startsWith(`${FENCE}\r\n`) ? '\r\n' : '\n';
  return `${FENCE}\n${delivered.toString({ lineWidth: 0, flowCollectionPadding: false })}${FENCE}\n`.replace(/\n/g, eol);
}

export function renderTemplate(parsed: ParsedTemplate, workspace: RenderWorkspace, model?: string): RenderResult {
  if (parsed.errors.length > 0) return { ok: false, errors: parsed.errors };
  if (!rewritesHeader(parsed.header) && !hasLiquid(parsed.body)) return { ok: true, text: parsed[SOURCE].text };
  const refused = valueErrors(parsed, workspace);
  if (refused.length > 0) return { ok: false, errors: refused };
  try {
    const body: string = hasLiquid(parsed.body) ? engine.parseAndRenderSync(parsed.body, contextFor(parsed.variables, workspace)) : parsed.body;
    return { ok: true, text: `${deliveredHeader(parsed, model)}${body}` };
  } catch (err) {
    return { ok: false, errors: [liquidError(err, parsed.bodyLine)] };
  }
}

/** The body's Liquid syntax error at its file line, or undefined (#336): a save refuses what would fail every workspace's render. The
 * module's own engine, so the parse is the one a render meets. */
export function liquidSyntaxError(parsed: ParsedTemplate): TemplateError | undefined {
  if (!hasLiquid(parsed.body)) return undefined;
  try {
    engine.parse(parsed.body);
    return undefined;
  } catch (err) {
    return liquidError(err, parsed.bodyLine);
  }
}

/** A piece of a body rendered as renderTemplate renders the whole, in the workspace's context (#319): the preview renders line by line and
 * asks Liquid whether a condition holds through it. The piece itself when it holds no Liquid; undefined when Liquid refuses it alone (an
 * unclosed tag, an unknown variable). */
export function renderFragment(parsed: ParsedTemplate, workspace: RenderWorkspace, text: string): string | undefined {
  if (!hasLiquid(text)) return text;
  try {
    return engine.parseAndRenderSync(text, contextFor(parsed.variables, workspace)) as string;
  } catch {
    return undefined;
  }
}

/** A file must be named .liquid when its body uses Liquid; a declared but unused variable alone does not (the lint flags it, 1.3). */
export const needsLiquid = (text: string): boolean => hasLiquid(splitHeader(text).body);

/** The name a template is delivered under: SKILL.md.liquid → SKILL.md. Claude Code ignores .liquid, so a raw template never reaches it. */
export const deliveredName = (path: string): string =>
  path.endsWith(LIQUID_SUFFIX) ? path.slice(0, -LIQUID_SUFFIX.length) : path;
