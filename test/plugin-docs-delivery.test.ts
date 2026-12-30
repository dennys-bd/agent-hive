import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pluginSource } from '../src/hooks-settings.js';
import { NO_BUILT_INS, parseTemplate, renderTemplate, type VariableValue } from '../src/template.js';
import { HIVE_VARIABLES } from './variables.js';

// #1352: how far each docs template takes the documents it writes, at each value of docsDelivery and with every yes/no variable on and off

const VALUES = ['none', 'commit', 'push', 'pr'] as const;
const SKILLS = ['spec', 'plan', 'decomposition', 'build'].map((name) => `skills/${name}/SKILL.md.liquid`);
const AGENTS = ['designer', 'system-designer'].map((name) => `agents/${name}.md.liquid`);
const PUSH = /git push -u origin/;
const DOCS_PR = /\/hive:pr --docs/;
const KEPT = /does not commit its docs/;

const textOf = (path: string): Promise<string> => readFile(join(pluginSource(), path), 'utf8');
/** The delivered body, front matter left out: a description is not conditional. */
function bodyWith(text: string, variables: Record<string, VariableValue>): string {
  const result = renderTemplate(parseTemplate(text), { name: 'a', variables, globals: {}, definitions: HIVE_VARIABLES, builtIns: NO_BUILT_INS });
  if (!result.ok) return assert.fail(`${result.errors[0]?.line}: ${result.errors[0]?.message}`);
  return result.text.replace(/^---\n[\s\S]*?\n---\n/, '');
}
/** Every on and off of the template's yes/no variables. */
function choices(text: string): Record<string, boolean>[] {
  const names = parseTemplate(text).variables.map(({ name }) => name).filter((name) => HIVE_VARIABLES.find((v) => v.name === name)?.type === 'boolean');
  return names.reduce<Record<string, boolean>[]>((all, name) => all.flatMap((one) => [{ ...one, [name]: true }, { ...one, [name]: false }]), [{}]);
}
const headings = (body: string): string[] => body.match(/^#{1,3} .*$/gm) ?? [];
const flat = (body: string): string => body.replace(/\s+/g, ' ');

test('each docs template says only its value\'s steps, with the same outline, no Liquid left and no doubled blank line (#1352)', async () => {
  for (const path of [...SKILLS, ...AGENTS]) {
    const text = await textOf(path);
    for (const others of choices(text)) {
      const outline = headings(bodyWith(text, others));
      for (const docsDelivery of VALUES) {
        const label = `${path} ${docsDelivery} ${JSON.stringify(others)}`;
        const body = bodyWith(text, { ...others, docsDelivery });
        assert.doesNotMatch(body, /\{\{|\{%|\n\n\n/, label);
        assert.deepEqual(headings(body), outline, label);
        assert.equal(PUSH.test(body), docsDelivery === 'push' || docsDelivery === 'pr', `${label}: the push`);
        assert.equal(DOCS_PR.test(body), docsDelivery === 'pr', `${label}: the PR`);
        assert.equal(KEPT.test(flat(body)), docsDelivery === 'none', `${label}: uncommitted`);
        if (docsDelivery === 'pr') assert.match(flat(body), /once (?:it is )?pushed,/i, `${label}: a push not made opens no PR`);
      }
    }
  }
});

test('under none no skill is told to commit a document, and each says at the end that it is uncommitted (#1352)', async () => {
  for (const path of SKILLS) {
    const text = await textOf(path);
    for (const others of choices(text)) {
      const body = flat(bodyWith(text, { ...others, docsDelivery: 'none' }));
      const label = `${path} ${JSON.stringify(others)}`;
      assert.doesNotMatch(body, /\bcommit (?:it|that path|the (?:spec|plan|file)|each file)\b/i, label);
      const end = body.slice(body.indexOf('## End'), body.indexOf('## Stops'));
      assert.match(end, /uncommitted/, `${label}: End`);
    }
  }
});

test('spec, plan and build accept uncommitted docs under none alone, naming the five folders (#1352)', async () => {
  const folders = { specsDir: 'd/specs', plansDir: 'd/plans', walkthroughsDir: 'd/walks', designsDir: 'd/screens', systemDesignsDir: 'd/system' };
  for (const name of ['spec', 'plan', 'build']) {
    const text = await textOf(`skills/${name}/SKILL.md.liquid`);
    for (const docsDelivery of VALUES) {
      const body = flat(bodyWith(text, { ...folders, docsDelivery }));
      const tree = body.slice(body.indexOf('## Working tree'), body.indexOf('## ', body.indexOf('## Working tree') + 3));
      assert.equal(tree.includes('do not make the tree dirty'), docsDelivery === 'none', `${name} ${docsDelivery}`);
      if (docsDelivery === 'none') for (const folder of Object.values(folders)) assert.ok(tree.includes(`\`${folder}\``), `${name}: ${folder}`);
    }
  }
  const build = flat(bodyWith(await textOf('skills/build/SKILL.md.liquid'), { docsDelivery: 'none', walkthrough: false }));
  assert.doesNotMatch(build, /walkthrough/i, 'with the walkthrough off its folder is not named either');
  assert.match(build, /never stage them/);
});

test('build pushes its docs on its own only when the prompt skips the PR; a designer still commits only when asked (#1352)', async () => {
  const build = flat(bodyWith(await textOf('skills/build/SKILL.md.liquid'), { docsDelivery: 'push' }));
  assert.match(build, /When the invoking prompt says to skip the PR, push the documents/);
  for (const path of AGENTS) {
    const text = await textOf(path);
    assert.match(flat(bodyWith(text, { docsDelivery: 'none' })), /only when the user asks for the commit in so many words/, path);
    for (const docsDelivery of VALUES) assert.match(bodyWith(text, { docsDelivery }), /Never commit unasked/, `${path} ${docsDelivery}`);
    assert.match(flat(bodyWith(text, { docsDelivery: 'pr' })), /As a subagent, stop at the push and say that the calling session runs it/, path);
  }
});
