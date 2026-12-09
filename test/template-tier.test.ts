import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveredHeader, NO_BUILT_INS, parseTemplate, type RenderWorkspace, renderTemplate } from '../src/template.js';
import { hasTier } from '../src/template-tier.js';

// #1131: a subagent's tier: key, read with its line and dropped from every delivered header. The first given line is file line 3.
const tiered = (...lines: string[]): string => ['---', 'name: x', ...lines, '---', 'Body.', ''].join('\n');
const TIER_VALUES = 'tier must be one of cheap, default, strong';
const AT: RenderWorkspace = { name: 'a', variables: {}, builtIns: NO_BUILT_INS };

test('tier: cheap, default and strong parse with the key\'s line; no key is no tier (#1131)', () => {
  for (const value of ['cheap', 'default', 'strong'] as const) {
    const parsed = parseTemplate(tiered(`tier: ${value}`));
    assert.deepEqual([parsed.errors, parsed.tier], [[], { value, line: 3 }], value);
  }
  assert.deepEqual(parseTemplate(tiered('description: D', 'tier: cheap')).tier, { value: 'cheap', line: 4 });
  assert.equal(parseTemplate(tiered('model: sonnet')).tier, undefined);
  assert.equal(hasTier(parseTemplate(tiered('tier: cheap')).header), true);
  assert.equal(hasTier(parseTemplate(tiered('model: sonnet')).header), false);
});

test('a tier outside the three, a number or null included, is one error at the key\'s line and no tier (#1131)', () => {
  for (const value of ['fast', '3', 'null', '[cheap]']) {
    const parsed = parseTemplate(tiered('description: D', `tier: ${value}`));
    assert.deepEqual(parsed.errors, [{ line: 4, message: TIER_VALUES }], value);
    assert.equal(parsed.tier, undefined, value);
  }
});

test('the delivered header drops tier: and any written model:, and writes the given model; with none given, no model (#1131)', () => {
  assert.equal(deliveredHeader(parseTemplate(tiered('tier: cheap')), 'sonnet'), '---\nname: x\nmodel: sonnet\n---\n');
  assert.equal(deliveredHeader(parseTemplate(tiered('model: opus', 'tier: strong')), 'sonnet'), '---\nname: x\nmodel: sonnet\n---\n', 'the tier\'s model replaces the written one');
  assert.equal(deliveredHeader(parseTemplate(tiered('tier: default', 'model: sonnet'))), '---\nname: x\n---\n', 'default names no model: the written one goes too');
  assert.equal(deliveredHeader(parseTemplate(tiered('tier: cheap'))), '---\nname: x\n---\n', 'a null cell is no model argument');
});

test('without tier:, a written model: stays byte for byte and the model argument is ignored (#1131)', () => {
  const written = tiered('model: sonnet  # mine');
  assert.equal(deliveredHeader(parseTemplate(written), 'opus'), written.slice(0, written.indexOf('Body.')));
});

test('renderTemplate hands the model to the header, in the source\'s line ending (#1131)', () => {
  assert.deepEqual(renderTemplate(parseTemplate(tiered('tier: cheap')), AT, 'sonnet'), { ok: true, text: '---\nname: x\nmodel: sonnet\n---\nBody.\n' });
  const crlf = tiered('tier: cheap').replace(/\n/g, '\r\n');
  assert.deepEqual(renderTemplate(parseTemplate(crlf), AT, 'sonnet'), { ok: true, text: '---\r\nname: x\r\nmodel: sonnet\r\n---\r\nBody.\r\n' });
  assert.deepEqual(renderTemplate(parseTemplate(tiered('tier: fast')), AT, 'sonnet'), { ok: false, errors: [{ line: 3, message: TIER_VALUES }] });
});
