import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveredHeader, NO_BUILT_INS, parseTemplate, type RenderWorkspace, renderTemplate } from '../src/template.js';
import { setTier } from '../src/template-edit.js';
import { hasTier, tierChoice } from '../src/template-tier.js';

// #1131: a subagent's tier: key, read with its line and dropped from every delivered header. The first given line is file line 3.
const tiered = (...lines: string[]): string => ['---', 'name: x', ...lines, '---', 'Body.', ''].join('\n');
const TIER_VALUES = 'tier must be one of cheap, default, strong';
const AT: RenderWorkspace = { name: 'a', variables: {}, globals: {}, builtIns: NO_BUILT_INS };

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

// #1132: the picker's write and what it shows. The header holds a flow declaration, so the rewrite must keep yaml's own style.
const HEADED = ['---', 'name: x', 'description: D', 'variables:', '  a: { default: one }', '---', 'Body {{ a }}.', ''];
const headed = (...extra: string[]): string => [...HEADED.slice(0, 5), ...extra, ...HEADED.slice(5)].join('\n');
const written = (text: string, tier: Parameters<typeof setTier>[1]): string => {
  const result = setTier(text, tier);
  if (!result.ok) throw new Error(result.error.message);
  return result.text;
};

test('setTier adds tier: last in a header without one, every other line untouched; undefined gives the text back byte for byte (#1132)', () => {
  const cheap = written(headed(), 'cheap');
  assert.equal(cheap, headed('tier: cheap'));
  assert.equal(written(cheap, undefined), headed());
});

test('setTier replaces an existing value in place; default is written as a value (#1132)', () => {
  assert.equal(written(headed('tier: cheap'), 'strong'), headed('tier: strong'));
  assert.equal(written(headed('tier: cheap'), 'default'), headed('tier: default'));
});

test('setTier undefined on a text with no tier: key answers the text unchanged (#1132)', () => {
  assert.equal(written(headed(), undefined), headed());
});

test('setTier keeps a CRLF file\'s endings (#1132)', () => {
  const crlf = ['---', 'name: x', 'description: D', '---', 'Body.', ''].join('\r\n');
  assert.equal(written(crlf, 'cheap'), ['---', 'name: x', 'description: D', 'tier: cheap', '---', 'Body.', ''].join('\r\n'));
});

test('setTier refuses a header that does not parse, a bad tier value included (#1132)', () => {
  assert.equal(setTier('---\nname: [\n---\nBody.\n', 'cheap').ok, false);
  assert.equal(setTier(headed('tier: fast'), 'cheap').ok, false);
});

test('tierChoice: no key is default; a tier is its value; an original\'s tier rides along; a hand-written model with no tier is handModel (#1132)', () => {
  assert.deepEqual(tierChoice(parseTemplate(tiered())), { value: 'default' });
  assert.deepEqual(tierChoice(parseTemplate(tiered('tier: strong'))), { value: 'strong' });
  assert.deepEqual(tierChoice(parseTemplate(tiered('tier: cheap')), parseTemplate(tiered('tier: strong'))), { value: 'cheap', original: 'strong' });
  assert.deepEqual(tierChoice(parseTemplate(tiered()), parseTemplate(tiered())), { value: 'default' }, 'an original with no tier names none');
  assert.deepEqual(tierChoice(parseTemplate(tiered('model: sonnet'))), { value: 'default', handModel: 'sonnet' });
  assert.deepEqual(tierChoice(parseTemplate(tiered('model: sonnet', 'tier: cheap'))), { value: 'cheap' }, 'a tier drops the written model at render');
});
