// Liquid conditions as data (#311, node 1.2 of #309): what the condition popover edits, parsed from a marker's text and written back to
// it. Node-free, like src/template.ts, so the editor and the server read a condition the same way.

export type ConditionOp = 'is' | 'isNot' | 'greaterThan' | 'contains' | 'hasValue' | 'isBlank' | 'isNo';
export type ConditionValue = string | number | boolean | null; // a number is a safe integer (#1221)

export interface ConditionTerm {
  variable: string;
  op: ConditionOp;
  value?: ConditionValue; // is, isNot, greaterThan (a number only) and contains
}

export interface Condition {
  connective: 'and' | 'or'; // 'and' for a single term
  terms: ConditionTerm[];
}

export interface ChainSpec {
  branches: Condition[]; // branches[0] is the if, the rest elsif
  else: boolean;
}

const VARIABLE = '[A-Za-z_][A-Za-z0-9_]*';
const LITERAL = `"[^"]*"|'[^']*'|true|false|nil|null|blank`;
const INTEGER = '-?\\d+';
const BARE = new RegExp(`^${VARIABLE}$`);
const COMPARISON = new RegExp(`^(${VARIABLE})\\s*(==|!=)\\s*(${LITERAL}|${INTEGER})$`);
const GREATER = new RegExp(`^(${VARIABLE})\\s*>\\s*(${INTEGER})$`); // #1221: the only order a condition holds
const INTEGER_TEXT = new RegExp(`^${INTEGER}$`);
const CONTAINS = new RegExp(`^(${VARIABLE})\\s+contains\\s+(${LITERAL})$`);
// Liquid words that read like a variable and are not one
const KEYWORDS = ['true', 'false', 'nil', 'null', 'blank', 'empty', 'and', 'or', 'contains'];
const QUOTED = /"[^"]*"|'[^']*'/g;
// The quoted alternatives consume strings first, so an " and " inside a value is never taken for a connective.
const CONNECTIVE = /"[^"]*"|'[^']*'|\s+(and|or)\s+/g;
const BLANK = Symbol('blank');

type Literal = ConditionValue | typeof BLANK;

function literal(text: string): Literal {
  if (text === 'blank') return BLANK;
  if (text === 'true' || text === 'false') return text === 'true';
  if (text === 'nil' || text === 'null') return null;
  if (INTEGER_TEXT.test(text)) return Number(text);
  return text.slice(1, -1); // a quoted string: Liquid has no escapes inside one
}

// A number past the safe range would be written back as another one, so the model does not hold it
const numberTerm = (variable: string, op: ConditionOp, value: number): ConditionTerm | null =>
  Number.isSafeInteger(value) && !KEYWORDS.includes(variable) ? { variable, op, value } : null;

function parseTerm(text: string): ConditionTerm | null {
  const term = text.trim();
  if (BARE.test(term)) return KEYWORDS.includes(term) ? null : { variable: term, op: 'hasValue' };
  const contains = CONTAINS.exec(term);
  if (contains !== null) {
    const value = literal(contains[2]);
    return value === BLANK ? null : { variable: contains[1], op: 'contains', value };
  }
  const greater = GREATER.exec(term);
  if (greater !== null) return numberTerm(greater[1], 'greaterThan', Number(greater[2]));
  const compared = COMPARISON.exec(term);
  if (compared === null || KEYWORDS.includes(compared[1])) return null;
  const [, variable, operator, raw] = compared;
  const value = literal(raw);
  if (operator === '==' && value === BLANK) return { variable, op: 'isBlank' };
  if (operator === '==' && value === false) return { variable, op: 'isNo' };
  if (typeof value === 'number') return numberTerm(variable, operator === '==' ? 'is' : 'isNot', value);
  if (value === BLANK) return null; // != blank has no op of its own
  return { variable, op: operator === '==' ? 'is' : 'isNot', value };
}

export function parseCondition(text: string): Condition | null {
  // Liquid has no parentheses: a text holding one means something the model cannot write back
  if (/[()]/.test(text.replace(QUOTED, ''))) return null;
  const cuts = [...text.matchAll(CONNECTIVE)].filter((match) => match[1] !== undefined);
  const connectives = new Set(cuts.map((match) => match[1]));
  // mixed and/or: Liquid reads it right to left with no parentheses, a trap the visual editor must not write
  if (connectives.size > 1) return null;
  const starts = [0, ...cuts.map((match) => (match.index ?? 0) + match[0].length)];
  const ends = [...cuts.map((match) => match.index ?? 0), text.length];
  const parsed = starts.map((start, index) => parseTerm(text.slice(start, ends[index])));
  const terms = parsed.filter((term): term is ConditionTerm => term !== null);
  if (terms.length !== parsed.length) return null;
  return { connective: connectives.has('or') ? 'or' : 'and', terms };
}

function formatValue(value: ConditionValue | undefined): string {
  if (typeof value === 'string') return value.includes('"') ? `'${value}'` : `"${value}"`;
  return value === undefined || value === null ? 'nil' : String(value);
}

function formatTerm({ variable, op, value }: ConditionTerm): string {
  switch (op) {
    case 'hasValue':
      return variable;
    case 'isBlank':
      return `${variable} == blank`;
    case 'isNo':
      return `${variable} == false`;
    case 'is':
      return `${variable} == ${formatValue(value)}`;
    case 'isNot':
      return `${variable} != ${formatValue(value)}`;
    case 'greaterThan':
      return `${variable} > ${formatValue(value)}`;
    case 'contains':
      return `${variable} contains ${formatValue(value)}`;
  }
}

// What formatTerm cannot write back as one marker that parses to the same term; the edits refuse it before writing anything.
const UNWRITABLE_TEXT = /[\r\n]|\{%|%\}|\{\{|\}\}/;

function termProblem({ variable, op, value }: ConditionTerm): string | undefined {
  if (!BARE.test(variable) || KEYWORDS.includes(variable)) return `"${variable}" is not a variable name`;
  if (op === 'greaterThan') return typeof value === 'number' && Number.isSafeInteger(value) ? undefined : 'greaterThan takes an integer';
  if (typeof value === 'number' && (op === 'contains' || !Number.isSafeInteger(value))) return `${op} cannot take the number ${value}`;
  if (op !== 'is' && op !== 'isNot' && op !== 'contains') return undefined;
  // a boolean is hasValue or isNo: "v == false" would read back as isNo, so is(false) could not round-trip
  if (typeof value === 'boolean') return `${op} cannot take the boolean ${value}: use hasValue or isNo`;
  if (typeof value !== 'string') return undefined;
  if (UNWRITABLE_TEXT.test(value)) return `the value [${value}] holds a line break or a Liquid delimiter`;
  return value.includes('"') && value.includes("'") ? `the value [${value}] holds both kinds of quote` : undefined;
}

/** The first reason a condition cannot be written as a marker's text, or undefined. */
export const conditionProblem = (condition: Condition): string | undefined =>
  condition.terms.map(termProblem).find((problem) => problem !== undefined);

export const formatCondition = (condition: Condition): string => condition.terms.map(formatTerm).join(` ${condition.connective} `);

// unless is the root design's way of writing "is no" on a first branch; anywhere else isNo is written v == false
const unlessVariable = (condition: Condition | undefined): string | undefined =>
  condition?.terms.length === 1 && condition.terms[0].op === 'isNo' ? condition.terms[0].variable : undefined;

/** The marker lines of a chain, so insert and replace write the same text. */
export function chainMarkers(chain: ChainSpec): string[] {
  if (chain.branches.length === 0) return [];
  const [first, ...rest] = chain.branches;
  const unless = unlessVariable(first);
  return [
    unless === undefined ? `{% if ${formatCondition(first)} %}` : `{% unless ${unless} %}`,
    ...rest.map((condition) => `{% elsif ${formatCondition(condition)} %}`),
    ...(chain.else ? ['{% else %}'] : []),
    unless === undefined ? '{% endif %}' : '{% endunless %}',
  ];
}
