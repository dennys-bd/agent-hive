import { expect, test } from 'vitest';
import { NO_BUILT_INS, parseTemplate } from '../../src/template';
import { type EditResult, setHeadingLevel, unlistVariable } from '../../src/template-edit';
import { type LintAnnotation, lintTemplate } from '../../src/template-lint';
import type { Variable } from '../../src/template-variables';
import type { AgentAnnotation, AgentFix } from '../../src/reviewer';
import { agentFixOf, fixOf, hasFix, kindOf } from '@/lib/annotation-fix';

// Lines: depth and ghost listed on 3, the fence 5, an undeclared reviewer on 6, ## A on 7, an h4 on 8, an unknown reference on 9
const TEXT = ['---', 'name: x', 'variables: [depth, ghost]', 'can: [read]', '---', 'Ask {{ reviewer }}.', '## A', '#### B', 'Run `/nowhere`.', ''].join('\n');
const DEFINED: Variable[] = [{ name: 'depth', owner: 'user', type: 'text', default: null, required: false }];
const annotations = lintTemplate(parseTemplate(TEXT), { self: { origin: 'hive', kind: 'skill', name: 'x' }, catalogue: [], definitions: DEFINED, workspaces: [{ name: 'hive', variables: {}, globals: {}, definitions: DEFINED, builtIns: NO_BUILT_INS }], scripts: [] });
function of(check: LintAnnotation['check']): LintAnnotation {
  const found = annotations.find((a) => a.check === check);
  if (found === undefined) throw new Error(`no ${check} annotation`);
  return found;
}

// The parse inside an EditResult holds a yaml Document, which toEqual cannot compare across two parses: the text and the map decide.
function same(a: EditResult | undefined, b: EditResult): boolean {
  return a?.ok === true && b.ok && a.text === b.text && JSON.stringify(a.map) === JSON.stringify(b.map);
}

test('fixOf takes a name out of the header for unused and for a listed name with no definition, sets a heading\'s level, and does nothing for the rest (#327, #1262)', () => {
  const ghost = annotations.find((a) => a.check === 'undeclared' && a.severity === 'yellow');
  const reviewer = annotations.find((a) => a.check === 'undeclared' && a.severity === 'red');
  expect([ghost?.variable, reviewer?.variable]).toEqual(['ghost', 'reviewer']);
  expect(same(fixOf(of('unused'), TEXT), unlistVariable(TEXT, 'depth'))).toBe(true);
  expect(same(ghost && fixOf(ghost, TEXT), unlistVariable(TEXT, 'ghost'))).toBe(true);
  expect(reviewer && fixOf(reviewer, TEXT)).toBeUndefined();
  expect(same(fixOf(of('heading'), TEXT), setHeadingLevel(TEXT, 8, 3))).toBe(true);
  expect(fixOf(of('reference'), TEXT)).toBeUndefined();
  expect(annotations.filter(hasFix).map((a) => [a.line, a.check])).toEqual([[3, 'undeclared'], [3, 'unused'], [8, 'heading']]);
});

const ADVICE: AgentAnnotation = { line: 1, severity: 'yellow', title: 'vague', body: 'say what runs', source: 'agent', kind: 'advice' };
// Lines: the step 1, a stop 2, the same step again 3
const STEPS = 'Run it.\nStop.\nRun it.\n';
const FIX: AgentFix = { line: 3, severity: 'yellow', title: 'vague', body: 'say what runs', source: 'agent', kind: 'fix', span: 'Run it.', replacement: 'Run the tests.' };
const CHECKS: LintAnnotation['check'][] = ['parse', 'render', 'undeclared', 'unused', 'required', 'reference', 'callRequired', 'heading'];

test("kindOf: a lint finding is a fix when hasFix holds and an advice otherwise, for every check; an agent finding's kind is its own (#981)", () => {
  expect(annotations.filter((a) => kindOf(a) === 'fix').map((a) => a.check)).toEqual(['undeclared', 'unused', 'heading']);
  expect(annotations.filter((a) => kindOf(a) === 'advice').map((a) => a.check)).toContain('reference');
  // without the variable or the level a fix needs, every check is an advice
  expect(CHECKS.map((check) => kindOf({ line: 1, severity: 'yellow', check, title: 't', body: 'b' }))).toEqual(CHECKS.map(() => 'advice'));
  expect([kindOf(ADVICE), kindOf(FIX), hasFix(ADVICE), hasFix(FIX)]).toEqual(['advice', 'fix', false, true]);
});

test("agentFixOf replaces the span's occurrence on its line, not an earlier identical one, over several lines too, and answers nothing once the span left its line (#981)", () => {
  expect(agentFixOf(FIX, STEPS)).toBe('Run it.\nStop.\nRun the tests.\n');
  expect(agentFixOf({ ...FIX, line: 1, span: 'Run it.\nStop.', replacement: 'Stop.' }, STEPS)).toBe('Stop.\nRun it.\n');
  expect(agentFixOf(FIX, 'Run it.\nStop.\nRun now.\n')).toBeUndefined();
  expect(agentFixOf(FIX, 'Run it.\nStop.\n')).toBeUndefined(); // its line is gone
});
