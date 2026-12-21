import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NO_BUILT_INS, parseTemplate, renderTemplate, type VariableValue } from '../src/template.js';
import { HIVE_VARIABLES } from './variables.js';

// #1215: the variables that turn an optional step or the user's approval on or off, one row per template; #1221: the counts, 0 being off
const PLUGIN = fileURLToPath(new URL('../../assets/plugin', import.meta.url)); // runs from dist/test
type Step = boolean | { min: number; default: number };
const REVIEWS: Step = { min: 0, default: 2 };
const STEPS: Record<string, Record<string, Step>> = {
  'skills/spec/SKILL.md.liquid': { reviewRounds: REVIEWS, architect: true, humanApproval: false },
  'skills/plan/SKILL.md.liquid': { reviewRounds: REVIEWS, humanApproval: false },
  'skills/build/SKILL.md.liquid': { codeReview: true, securityReview: true, fixTries: { min: 1, default: 3 } },
  'skills/decomposition/SKILL.md.liquid': { reviewRounds: REVIEWS, decompositionPauses: true, humanApproval: false },
  'skills/benchmark/SKILL.md.liquid': { reviewRounds: REVIEWS, smokeRound: { min: 0, default: 2 } },
  'agents/designer.md.liquid': { reviewRounds: REVIEWS },
  'agents/system-designer.md.liquid': { reviewRounds: REVIEWS },
};
// What the body says only while the variable is on, whatever the template's other variables hold: any of `said` is a leftover when it is off,
// and `step` is the step itself, which no mention elsewhere stands in for when it is on
const SAID: [path: string, variable: string, said: RegExp, step: RegExp][] = [
  ['skills/spec/SKILL.md.liquid', 'reviewRounds', /^## Review$|spec-reviewer|write, review, commit|review Issues|review it again/m, /^## Review$/m],
  ['skills/spec/SKILL.md.liquid', 'architect', /hive:architect/, /dispatch\s+`hive:architect`/],
  ['skills/spec/SKILL.md.liquid', 'humanApproval', /One gate, in chat|does not approve the design/, /^One gate, in chat/m],
  ['skills/plan/SKILL.md.liquid', 'reviewRounds', /^## (Review|Subagents)$|plan-reviewer|and reviewed|review Issues/m, /^## Review$/m],
  ['skills/plan/SKILL.md.liquid', 'humanApproval', /^## Approval$|does not approve the plan/m, /^## Approval$/m],
  ['skills/build/SKILL.md.liquid', 'codeReview', /code.review/i, /^## Code review$/m],
  ['skills/build/SKILL.md.liquid', 'securityReview', /security.(review|pass)/i, /^## Security review$/m],
  ['skills/decomposition/SKILL.md.liquid', 'reviewRounds', /^## Review$|reviewer|have it reviewed|the review's findings|and review/m, /^## Review$/m],
  ['skills/decomposition/SKILL.md.liquid', 'decompositionPauses', /\bpauses?\b/i, /^## Pauses$/m],
  ['skills/decomposition/SKILL.md.liquid', 'humanApproval', /^## Approval$|does not approve the tree/m, /^## Approval$/m],
  ['skills/benchmark/SKILL.md.liquid', 'reviewRounds', /^## Review$|reviewer|before the\s+review/m, /^## Review$/m],
  ['skills/benchmark/SKILL.md.liquid', 'smokeRound', /smoke|state\.json/i, /^## Smoke round$/m],
  ['agents/designer.md.liquid', 'reviewRounds', /^## (Review|Open findings)$|reviewer|the review\b|reviewed|"Audit"|blocking/m, /^## Review$/m],
  ['agents/system-designer.md.liquid', 'reviewRounds', /^## (Review|Open findings)$|reviewer|the review\b|blocking/m, /^## Review$/m],
];

const templateText = (path: string): Promise<string> => readFile(join(PLUGIN, path), 'utf8');
/** The delivered body for workspace a; a failed render names its first error. */
function bodyWith(text: string, variables: Record<string, VariableValue> = {}): string {
  const result = renderTemplate(parseTemplate(text), { name: 'a', variables, globals: {}, definitions: HIVE_VARIABLES, builtIns: NO_BUILT_INS });
  if (!result.ok) return assert.fail(`${result.errors[0]?.line}: ${result.errors[0]?.message}`);
  return result.text.replace(/^---\n[\s\S]*?\n---\n/, '');
}
/** Every combination of the values each name is given. */
const combinations = <T extends VariableValue>(choices: Record<string, readonly T[]>): Record<string, T>[] =>
  Object.entries(choices).reduce<Record<string, T>[]>((acc, [name, values]) => acc.flatMap((one) => values.map((value) => ({ ...one, [name]: value }))), [{}]);
const BOTH = [true, false] as const;
/** What a step's variable is tried at: on and off, or a count's default, 1 and, where it can be off, 0. */
const tried = (step: Step): readonly VariableValue[] => (typeof step === 'boolean' ? BOTH : step.min === 0 ? [step.default, 1, 0] : [step.default, 1]);
const triedAt = (steps: Record<string, Step>): Record<string, readonly VariableValue[]> =>
  Object.fromEntries(Object.entries(steps).map(([name, step]) => [name, tried(step)]));
/** The top-level list numbers that neither start a list nor follow the one before. */
function gaps(body: string): number[] {
  const numbers = [...body.matchAll(/^(\d+)\. /gm)].map(([, digits]) => Number(digits));
  return numbers.filter((value, index) => value !== 1 && value !== (numbers[index - 1] ?? 0) + 1);
}

test('each template lists its step variables, defined with their types, ranges and defaults (#1215, #1221, #1262)', async () => {
  for (const [path, steps] of Object.entries(STEPS)) {
    const { errors, variables } = parseTemplate(await templateText(path));
    assert.deepEqual(errors, [], path);
    for (const [name, step] of Object.entries(steps)) {
      assert.ok(variables.some((listed) => listed.name === name), `${path} lists ${name}`);
      const variable = HIVE_VARIABLES.find((v) => v.name === name);
      const expected = typeof step === 'boolean' ? ['boolean', undefined, undefined, step] : ['integer', step.min, undefined, step.default];
      assert.deepEqual([variable?.type, variable?.min, variable?.max, variable?.default], expected, `${path}: ${name}`);
    }
  }
});

test('every combination of a template\'s yes/no values and counts renders with no Liquid, no gap in a numbered list and no doubled blank line (#1215)', async () => {
  for (const [path, steps] of Object.entries(STEPS)) {
    const text = await templateText(path);
    const declared = HIVE_VARIABLES.filter(({ name }) => parseTemplate(text).variables.some((listed) => listed.name === name));
    assert.deepEqual(declared.filter(({ type, name }) => type === 'integer' && !(name in steps)), [], `${path}: a count this file does not try`);
    const booleans = declared.filter((variable) => variable.type === 'boolean').map((variable) => [variable.name, BOTH] as const);
    for (const values of combinations({ ...Object.fromEntries(booleans), ...triedAt(steps) })) {
      const body = bodyWith(text, values);
      const label = `${path} ${JSON.stringify(values)}`;
      assert.doesNotMatch(body, /\{\{|\{%/, label);
      assert.deepEqual(gaps(body), [], label);
      assert.doesNotMatch(body, /\n\n\n/, label);
    }
  }
});

test('a step that is off is not mentioned, and one that is on is (#1215)', async () => {
  for (const [path, variable, said, step] of SAID) {
    const text = await templateText(path);
    const { [variable]: own, ...others } = triedAt(STEPS[path] ?? {});
    for (const values of combinations(others)) {
      for (const value of own ?? assert.fail(`${path}: ${variable} has no row in STEPS`)) {
        const label = `${path} ${variable}=${value} ${JSON.stringify(values)}`;
        const body = bodyWith(text, { ...values, [variable]: value });
        if (value === false || value === 0) {
          assert.doesNotMatch(body, said, label);
        } else {
          assert.match(body, said, label);
          assert.match(body, step, label);
        }
      }
    }
  }
});

test('no description names a reviewer or the architect: a variable may have turned it off (#1215)', async () => {
  for (const path of Object.keys(STEPS)) {
    assert.doesNotMatch(String(parseTemplate(await templateText(path)).header.description), /hive:(architect|[a-z-]+-reviewer)/, path);
  }
});

test('/hive:spec names each subagent it still dispatches, and has no Subagents section with both off (#1215)', async () => {
  const text = await templateText('skills/spec/SKILL.md.liquid');
  assert.match(bodyWith(text), /replaces `hive:architect`\s+or `hive:spec-reviewer`\. Say/);
  assert.match(bodyWith(text, { reviewRounds: 0 }), /replaces `hive:architect`\. Say/);
  assert.match(bodyWith(text, { architect: false }), /replaces `hive:spec-reviewer`\. Say/);
  assert.doesNotMatch(bodyWith(text, { architect: false, reviewRounds: 0 }), /^## Subagents$/m);
  assert.match(bodyWith(text, { architect: false }), /\*\*Architectural path\*\*: once the rounds are closed, present the whole design/);
  assert.doesNotMatch(text, /chatApproval/, 'humanApproval took its place');
});

test('/hive:plan asks for the approval after the review and before the commit, and says there is no gate with humanApproval off (#1215)', async () => {
  const text = await templateText('skills/plan/SKILL.md.liquid');
  const asked = bodyWith(text, { humanApproval: true });
  const at = ['## Review', '## Approval', '## Commit'].map((heading) => asked.indexOf(`\n${heading}\n`));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], 'Review, Approval, Commit, in that order');
  assert.doesNotMatch(asked, /is no approval gate/);
  assert.match(asked, /There is no gate when the invoking prompt says not to ask/);
  assert.match(bodyWith(text), /is no approval gate at the end/);
});

test('hive:planner skips a review and an approval only when the skill has them, and its description promises neither (#1215)', async () => {
  const text = await templateText('agents/planner.md');
  assert.match(text, /when it has an "Approval", that the user has not approved it/, 'a gate that is on and skipped is said');
  assert.match(text, /skip "Review" and "Approval", when the skill has them/);
  assert.match(text, /when the skill has a "Review", that the plan is unreviewed/);
  assert.doesNotMatch(String(parseTemplate(text).header.description), /reviews/);
});

test('/hive:build keeps its open findings and the stop on CRITICAL while either review is on, whichever the notes are (#1215)', async () => {
  const text = await templateText('skills/build/SKILL.md.liquid');
  for (const values of combinations({ walkthrough: BOTH, codeReview: BOTH, securityReview: BOTH })) {
    const body = bodyWith(text, values);
    const label = JSON.stringify(values);
    for (const said of ['## Open findings', 'CRITICAL findings that cannot be fixed', 'a fix from the reviews', 'language-specific reviewer']) {
      assert.equal(body.replace(/\s+/g, ' ').includes(said), values.codeReview || values.securityReview, `${label}: ${said}`);
    }
    assert.doesNotMatch(body, /\bstage \d/i, `${label}: a section is named, never numbered`);
  }
});

test('each review of /hive:build stands without the other (#1215)', async () => {
  const text = await templateText('skills/build/SKILL.md.liquid');
  const both = bodyWith(text);
  assert.match(both, /saying in its prompt that a security pass\s+follows\. Fix CRITICAL/);
  assert.match(both, /On the same diff, after the code review's fixes\./);
  const security = bodyWith(text, { codeReview: false });
  assert.match(security, /On the whole diff, once every task is green\./);
  assert.match(security, /MEDIUM: fix\s+when cheap, otherwise keep them for the walkthrough/);
});

test('/hive:decomposition without pauses takes its decisions and lists them, the overlaps and the open findings at its end (#1215)', async () => {
  const text = await templateText('skills/decomposition/SKILL.md.liquid');
  const endOf = (body: string): string => /\n## End\n([\s\S]*?)\n## Stops\n/.exec(body)?.[1] ?? assert.fail('no End section');
  const body = bodyWith(text, { decompositionPauses: false });
  assert.match(body, /each decision nothing else holds yourself, and write it there marked\s+`\(assumed\)`/);
  for (const said of ['the overlaps kept, each pair with the paths it shares', 'the decisions marked `(assumed)`', "the review's findings left open"]) assert.ok(endOf(body).includes(said), said);
  assert.ok(!endOf(bodyWith(text, { decompositionPauses: false, reviewRounds: 0 })).includes('findings'));
  assert.match(body, /and nothing settles it safely\./);
  assert.doesNotMatch(bodyWith(text), /\(assumed\)/, 'with the pauses on, the user decides');
});

test('/hive:decomposition asks for the approval just before its end, and its reference leaves the pauses to the skill (#1215)', async () => {
  const body = bodyWith(await templateText('skills/decomposition/SKILL.md.liquid'), { humanApproval: true });
  assert.match(body, /\n## Approval\n[\s\S]*?There is no gate when the invoking prompt says not to ask\.\n\n## End\n/);
  assert.match(body, /The whole tree is approved at "Approval", not in a pause/);
  assert.doesNotMatch(await templateText('reference/decomposition.md'), /\bpause\b/);
});

test('/hive:benchmark without a smoke round ends by saying the full draft is ready, unless its review still blocks it (#1215)', async () => {
  const text = await templateText('skills/benchmark/SKILL.md.liquid');
  assert.match(bodyWith(text, { smokeRound: 0 }), /the reviewer's verdict, and tell the user\s+the full draft is ready to run, unless a finding is still blocking\./);
  assert.match(bodyWith(text, { smokeRound: 0, reviewRounds: 0 }), /Report the full draft's id, and tell the user\s+the full draft is ready to run\.\n/);
  assert.doesNotMatch(bodyWith(text), /^## \d/m, 'a section is named, never numbered');
});

test('a designer with its review off still runs its check, and with it on asks the calling session for the reviewer (#1215)', async () => {
  for (const [path, variable, check, reviewer] of [
    ['agents/designer.md.liquid', 'reviewRounds', /^## Check that each screen renders$/m, 'hive:design-reviewer'],
    ['agents/system-designer.md.liquid', 'reviewRounds', /^## The check$/m, 'hive:system-design-reviewer'],
  ] as const) {
    const text = await templateText(path);
    assert.match(bodyWith(text, { [variable]: 0 }), check, path);
    assert.match(bodyWith(text), new RegExp(`Your answer then asks the calling session to dispatch\\s+\`${reviewer}\``), path);
  }
});

test('a count is said as its value, in words that hold for any number (#1221)', async () => {
  const flat = async (path: string, variables: Record<string, VariableValue>): Promise<string> => bodyWith(await templateText(path), variables).replace(/\s+/g, ' ');
  for (const [path, steps] of Object.entries(STEPS)) {
    for (const count of [1, 5]) {
      if ('reviewRounds' in steps) {
        const body = await flat(path, { reviewRounds: count });
        assert.match(body, new RegExp(`ounds at most(, one dispatch each)?: ${count}\\.`), `${path} ${count}`);
        assert.doesNotMatch(body, /two rounds|the second round|once more/i, `${path} ${count}`);
      }
    }
  }
  for (const count of [1, 5]) {
    const build = await flat('skills/build/SKILL.md.liquid', { fixTries: count });
    for (const said of [`attempts per failure at most: ${count} (see`, `Attempts per failure at most: ${count}. When it still fails after the last,`, `after build-fix attempt ${count},`]) assert.ok(build.includes(said), said);
    const smoke = await flat('skills/benchmark/SKILL.md.liquid', { smokeRound: count });
    assert.ok(smoke.includes(`Smoke drafts at most: ${count}. After the last,`), String(count));
  }
});

test('/hive:build keeps both of its reviews whatever reviewRounds says (#1221)', async () => {
  const text = await templateText('skills/build/SKILL.md.liquid');
  assert.equal(bodyWith(text, { reviewRounds: 0 }), bodyWith(text));
});

test('no file of the plugin names a variable reviewRounds replaced, and no description states a count a variable sets (#1221)', async () => {
  const files = (await readdir(PLUGIN, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  for (const { parentPath, name } of files) {
    assert.doesNotMatch(await readFile(join(parentPath, name), 'utf8'), /\b(spec|plan|decomposition|benchmark|design|systemDesign)Review\b/, name);
  }
  for (const path of Object.keys(STEPS)) {
    assert.doesNotMatch(String(parseTemplate(await templateText(path)).header.description), /\b(two|three|\d+) (rounds|tries|attempts|smoke)/i, path);
  }
});
