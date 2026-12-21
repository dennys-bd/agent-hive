import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deliveredName, type ParsedTemplate, NO_BUILT_INS, parseTemplate, type RenderWorkspace } from '../src/template.js';
import { type LintAnnotation, type LintInput, type LintItem, lintTemplate } from '../src/template-lint.js';
import { namesRead } from '../src/template-variables.js';
import { defined, HIVE_VARIABLES } from './variables.js';

// The structural lint (#312): each check alone, the grouping of workspaces, the render's dedup, the shipped plugin linting clean.
// Escaped, so the linter does not read a plain string's ${...} as a template mistake.
const PLUGIN_ROOT = `\${HIVE_PLUGIN_ROOT}`;
const DEFINED = [
  defined('branch', { required: true }), defined('e2eCommand', { owner: 'user', required: true }), defined('v', { required: true }),
  ...['a', 'b', 'd'].map((name) => defined(name, { default: name })),
  defined('flags', { type: 'list', values: ['none', 'always'], default: 'none' }), defined('rounds', { type: 'integer', min: 0, max: 5, default: 2 }),
];
const at = (name: string, variables: RenderWorkspace['variables'] = {}, globals: RenderWorkspace['globals'] = {}): RenderWorkspace => ({ name, variables, globals, definitions: DEFINED, builtIns: NO_BUILT_INS });

const STACKED: LintItem = { origin: 'hive', kind: 'skill', name: 'stacked-branch', variables: ['branch', 'workspace'] };
const INPUT: LintInput = {
  self: { origin: 'hive', kind: 'skill', name: 'x' },
  catalogue: [
    STACKED,
    { origin: 'hive', kind: 'specialist', name: 'architect', variables: [] },
    { origin: 'hive-site', kind: 'skill', name: 'deploy', variables: [] },
  ],
  definitions: DEFINED,
  workspaces: [at('hive', { branch: 'main' }), at('hive-site')],
  scripts: ['scripts/check-hv.mjs'],
};

/** A template named x: line 1 is the fence, line 2 its name, the given header lines from line 3, then the fence and the body. */
const template = (header: string[], body: string[]): ParsedTemplate =>
  parseTemplate(['---', 'name: x', ...header, '---', ...body, ''].join('\n'));
/** Each annotation as `<line> <severity> <check> <title>`, in the lint's order. */
const brief = (annotations: LintAnnotation[]): string[] =>
  annotations.map(({ line, severity, check, title }) => `${line} ${severity} ${check} ${title}`);
const lint = (header: string[], body: string[]): string[] => brief(lintTemplate(template(header, body), INPUT));

test('a header error is answered alone: nothing else is checked (#312)', () => {
  assert.deepEqual(lint(['variables:', '  a: { default: 3 }'], ['{{ nobody }}', '# A', '### C']), [
    '3 red parse variables must be a list of names; a variable is defined in Settings',
  ]);
});

test('a Liquid parse error in the body is red at its file line and stops the variable checks (#312)', () => {
  const annotations = lint([], ['ok', '{% if workspace %}open {{ nobody }}']);
  assert.equal(annotations.length, 1, annotations.join('\n'));
  assert.match(annotations[0], /^5 red parse .*not closed/);
  assert.doesNotMatch(annotations[0], /line:\d/, 'the body-relative position is not repeated');
});

test('a name with no definition is red on each line that reads it, yellow on the header line when only the header has it, and a built-in is always there (#312, #1262)', () => {
  assert.deepEqual(lint([], ['# T', 'Ask {{ reviewer }} and {{ reviewer | upcase }}.', 'For {{ workspace }}, {{ reviewer }}.']), [
    '5 red undeclared undeclared variable reviewer',
    '6 red undeclared undeclared variable reviewer',
  ]);
  assert.deepEqual(lint(['variables: [reviewer]'], ['Ask.']), ['3 yellow undeclared undeclared variable reviewer']);
  assert.deepEqual(lint(['variables: [reviewer]'], ['{{ reviewer }}']), ['5 red undeclared undeclared variable reviewer'], 'the line that reads it says it once');
});

test('a name read and not listed is no finding; one read only in an else is read; one listed and never read is yellow (#312, #1262)', () => {
  assert.deepEqual(lint([], ['{{ a }}']), []);
  assert.deepEqual(
    lint(['variables:', '  - a', '  - b', '  - d'], ['{% if b %}yes{% else %}{{ a }} {{ c }}{% endif %}']),
    ['6 yellow unused unused variable d', '8 red undeclared undeclared variable c'],
  );
});

test('a required variable missing in two workspaces is one annotation, on the first line that reads it, naming both (#312, #1262)', () => {
  const header = ['variables:', '  - e2eCommand'];
  assert.deepEqual(lintTemplate(template(header, ['# T', '{{ e2eCommand }}', '{{ e2eCommand }}']), INPUT), [
    {
      line: 7,
      severity: 'red',
      check: 'required',
      title: 'missing e2eCommand · hive, hive-site',
      body: '"e2eCommand" is required and has no value for hive, hive-site.',
      workspaces: ['hive', 'hive-site'],
      variable: 'e2eCommand',
    },
  ]);
  const one = { ...INPUT, workspaces: [at('hive', { e2eCommand: 'x' }), at('hive-site', { e2eCommand: null })] };
  assert.deepEqual(brief(lintTemplate(template(header, ['{{ e2eCommand }}']), one)), ['6 red required missing e2eCommand · hive-site'], 'an explicit null is no value');
  assert.deepEqual(lint(header, ['Nothing.']), ['4 yellow unused unused variable e2eCommand'], 'a template that does not read it misses nothing');
});

test('a value its definition cannot take is red where it is first read, naming the workspaces and whose value it is, with no render finding beside it (#621, #1173, #1221)', () => {
  const found = (...workspaces: RenderWorkspace[]) => lintTemplate(template([], ['{{ flags }}']), { ...INPUT, workspaces });
  const globals = { flags: 'sometimes' };
  assert.deepEqual(found(at('hive', { flags: 'sometimes' }), at('hive-site', { flags: 'always' })), [{
    line: 4, severity: 'red', check: 'value', title: 'invalid flags · hive', body: '"flags": the workspace value of hive must be one of none, always.', workspaces: ['hive'], variable: 'flags',
  }]);
  assert.deepEqual(found(at('hive', {}, globals), at('hive-site', { flags: 'always' }, globals), at('old', {}, globals)).map((a) => [a.title, a.body]),
    [['invalid flags · hive, old', '"flags": the global value must be one of none, always.']]);
  assert.equal(found(at('hive', { flags: 'x' }, globals), at('old', {}, globals))[0]?.body, '"flags": the workspace value of hive and the global value must be one of none, always.');
  assert.equal(lintTemplate(template([], ['{{ rounds }}']), { ...INPUT, workspaces: [at('hive', { rounds: 6 })] })[0]?.body, '"rounds": the workspace value of hive must be an integer from 0 to 5.');
});

test('neither template-refs.ts nor template-lint.ts imports from node, so the UI can bundle them as is (#312)', () => {
  // Runs from dist/test: the TypeScript sources are read as text.
  const imports = (file: string): string[] => {
    const source = readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8');
    assert.doesNotMatch(source, /\bprocess\.|\brequire\(|import\(/, file);
    return [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
  };
  assert.deepEqual(imports('template-refs.ts'), ['./template.js']);
  assert.deepEqual(imports('template-lint.ts'), ['./template.js', './template-refs.js', './template-tier.js', './template-variables.js', './types.js']);
  assert.deepEqual(imports('template-map.ts'), ['./template-condition.js', './template.js']);
});

test('a reference to nothing is yellow; a Hive item, a workspace skill, a script and the template itself resolve (#312)', () => {
  assert.deepEqual(lint([], ['Run `/nowhere`.', 'Ask hive:ghost.', 'Then scripts/missing.mjs.', 'Not hive:deploy either.']), [
    '4 yellow reference unknown skill, agent or script /nowhere',
    '5 yellow reference unknown skill, agent or script hive:ghost',
    '6 yellow reference unknown skill, agent or script scripts/missing.mjs',
    '7 yellow reference unknown skill, agent or script hive:deploy',
  ]);
  assert.deepEqual(lint([], [`Run \`/deploy\`, hive:architect, \`/hive:x\` and \`node "${PLUGIN_ROOT}/scripts/check-hv.mjs"\`.`]), []);
});

test('calling a Hive skill whose required variable has no value in a workspace is red on the calling line (#312)', () => {
  assert.deepEqual(lintTemplate(template([], ['Then run `/stacked-branch`.', 'And /hive:stacked-branch twice: /hive:stacked-branch.']), INPUT), [
    {
      line: 4,
      severity: 'red',
      check: 'callRequired',
      title: 'missing branch · /stacked-branch · hive-site',
      body: '/stacked-branch requires "branch", which has no value for hive-site.',
      workspaces: ['hive-site'],
      variable: 'branch',
      ref: '/stacked-branch',
    },
    {
      line: 5,
      severity: 'red',
      check: 'callRequired',
      title: 'missing branch · /hive:stacked-branch · hive-site',
      body: '/hive:stacked-branch requires "branch", which has no value for hive-site.',
      workspaces: ['hive-site'],
      variable: 'branch',
      ref: '/hive:stacked-branch',
    },
  ]);
});

test('a render error is one annotation naming its workspaces; a workspace missing a required variable is not rendered (#312)', () => {
  const both = lintTemplate(template([], ["{% include 'secrets' %}"]), INPUT);
  assert.deepEqual(both.map(({ line, severity, check, workspaces }) => [line, severity, check, workspaces]), [[4, 'red', 'render', ['hive', 'hive-site']]]);
  assert.match(both[0].title, /secrets/);
  assert.equal(both[0].body, 'The render for hive, hive-site fails here.');

  const partial = lintTemplate(template([], ['{{ branch }}', "{% include 'secrets' %}"]), INPUT);
  assert.deepEqual(partial.map(({ line, check, workspaces }) => [line, check, workspaces]), [
    [4, 'required', ['hive-site']],
    [5, 'render', ['hive']],
  ]);

  assert.deepEqual(lint([], ['{{ reviewer }}']), ['4 red undeclared undeclared variable reviewer'], 'no render error repeats a static one');
});

test('a heading deeper than the previous by more than one level is yellow; fences and the first heading are not checked (#312)', () => {
  assert.deepEqual(
    lint([], [
      '### first',
      '# A',
      '### skipped',
      '## B',
      '#### skipped again',
      '```md',
      '# quoted',
      '#### quoted',
      '```',
      '````markdown',
      '```mermaid',
      '```',
      '###### inside the outer fence',
      '````',
      '## C',
      '####### not a heading',
      '#no space',
    ]),
    ['6 yellow heading skipped level: h1 to h3', '8 yellow heading skipped level: h2 to h4'],
  );
});

test('annotations sort by line, then red before yellow, then title (#312)', () => {
  assert.deepEqual(lint([], ['Run scripts/missing.mjs, hive:ghost and `/nowhere`, then /hive:stacked-branch.']), [
    '4 red callRequired missing branch · /hive:stacked-branch · hive-site',
    '4 yellow reference unknown skill, agent or script /nowhere',
    '4 yellow reference unknown skill, agent or script hive:ghost',
    '4 yellow reference unknown skill, agent or script scripts/missing.mjs',
  ]);
});

const PLUGIN = new URL('../../assets/plugin/', import.meta.url); // this file runs from dist/test/
test('every shipped skill and agent lints clean against a catalogue of the plugin and its scripts (#312)', () => {
  const read = (path: string): ParsedTemplate => parseTemplate(readFileSync(new URL(path, PLUGIN), 'utf8'));
  const skills = readdirSync(new URL('skills/', PLUGIN), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ kind: 'skill' as const, name: entry.name, path: `skills/${entry.name}/SKILL.md.liquid` }));
  const agents = readdirSync(new URL('agents/', PLUGIN))
    .filter((file) => deliveredName(file).endsWith('.md'))
    .map((file) => ({ kind: 'specialist' as const, name: deliveredName(file).slice(0, -'.md'.length), path: `agents/${file}` }));
  assert.ok(agents.some((agent) => agent.path === 'agents/designer.md.liquid' && agent.name === 'designer'), 'the designer template is linted (#416)');
  const shipped = [...skills, ...agents].map((item) => ({ ...item, parsed: read(item.path) }));
  const catalogue: LintItem[] = shipped.map(({ kind, name, parsed }) => ({ origin: 'hive', kind, name, variables: [...namesRead(parsed).keys()] }));
  const scripts = readdirSync(new URL('scripts/', PLUGIN)).map((file) => `scripts/${file}`);
  assert.ok(skills.length > 0 && agents.length > 0 && scripts.length > 0, 'the plugin was read');
  for (const { kind, name, path, parsed } of shipped) {
    const input: LintInput = { self: { origin: 'hive', kind, name }, catalogue, definitions: HIVE_VARIABLES, workspaces: ['hive', 'hive-site'].map((name) => ({ ...at(name), definitions: HIVE_VARIABLES })), scripts };
    assert.deepEqual(lintTemplate(parsed, input), [], path);
  }
});

test('two Hive skills called on one line that miss the same variable name each get their annotation (#312)', () => {
  const catalogue: LintItem[] = ['a', 'b'].map((name) => ({ origin: 'hive', kind: 'skill', name, variables: ['v'] }));
  assert.deepEqual(brief(lintTemplate(template([], ['Run `/a` and `/b`.']), { ...INPUT, catalogue })), [
    '4 red callRequired missing v · /a · hive, hive-site',
    '4 red callRequired missing v · /b · hive, hive-site',
  ]);
});

test('a runaway render stops the other workspaces once the budget is spent, so one lint costs about one render limit (#312)', () => {
  const workspaces = ['a', 'b', 'c', 'd'].map((name) => at(name));
  const started = Date.now();
  const annotations = lintTemplate(template([], ['{% for i in (1..99999999) %}{{ i }}{% endfor %}']), { ...INPUT, workspaces });
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  assert.equal(annotations.length, 1);
  assert.equal(annotations[0].check, 'render');
});

test('each finding names what a fix or a card needs: the variable, the reference as written, the level the map nests a heading as (#327)', () => {
  // lines: 3 variables:, 4 a, 5 the fence, 6 {{ nobody }}, 7 the reference, 8 ## A, 9 #### B
  const annotations = lintTemplate(template(['variables:', '  - a'], ['{{ nobody }}', 'Run `/nowhere`.', '## A', '#### B']), INPUT);
  assert.deepEqual(annotations.map(({ line, check, variable, ref, level }) => [line, check, variable, ref, level]), [
    [4, 'unused', 'a', undefined, undefined],
    [6, 'undeclared', 'nobody', undefined, undefined],
    [7, 'reference', undefined, '/nowhere', undefined],
    [9, 'heading', undefined, undefined, 3],
  ]);
});

test('a template reading fork.pr, baseBranch or nestedRepos without listing them has no undeclared finding; listing fork is the parse\'s red (#742, decision 6)', () => {
  assert.deepEqual(lint([], ['{% if fork %}{{ fork.pr }}{% endif %} {{ baseBranch }} {{ nestedRepos | join: ", " }}']), []);
  assert.deepEqual(lint(['variables:', '  - fork'], ['{{ fork }}']), ['4 red parse variable "fork": fork is built in and cannot be listed']);
});

test('a template reading gitlabHosts without listing it has no undeclared finding (#1044, decision 11)', () => {
  assert.deepEqual(lint([], ['{% if gitlabHosts contains "git.example.com" %}listed{% endif %}']), []);
});

test('a tier in a skill is red at its line; in a specialist it is no finding; a value outside the three is a parse error (#1131)', () => {
  assert.deepEqual(lint(['tier: cheap'], ['Body.']), ['3 red parse tier is only for subagents']);
  const specialist: LintInput = { ...INPUT, self: { origin: 'hive', kind: 'specialist', name: 'x' } };
  assert.deepEqual(brief(lintTemplate(template(['tier: cheap'], ['Body.']), specialist)), []);
  assert.deepEqual(brief(lintTemplate(template(['tier: fast'], ['Body.']), specialist)), ['3 red parse tier must be one of cheap, default, strong']);
});

