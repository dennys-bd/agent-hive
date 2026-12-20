import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commentToMarkdown } from '../../src/sources/clickup-comments.js';

// the comment ClickUp answered for the Markdown below (the spike's probe 6), verbatim
const FULL_COMMENT: unknown = [
  {"text": "Title", "attributes": {}},
  {"text": "\n", "attributes": {"header": 1}},
  {"text": "\nplain ", "attributes": {}},
  {"text": "bold", "attributes": {"bold": true}},
  {"text": " ", "attributes": {}},
  {"text": "it", "attributes": {"italic": true}},
  {"text": " ", "attributes": {}},
  {"text": "no", "attributes": {"strike": true}},
  {"text": " ", "attributes": {}},
  {"text": "code", "attributes": {"code": true}},
  {"text": " ", "attributes": {}},
  {"text": "link", "attributes": {"link": "https://example.com"}},
  {"text": "\n\none", "attributes": {}},
  {"text": "\n", "attributes": {"list": "bullet"}},
  {"text": "nested", "attributes": {}},
  {"text": "\n", "attributes": {"list": "bullet", "indent": 1}},
  {"text": "two", "attributes": {}},
  {"text": "\n", "attributes": {"list": "bullet"}},
  {"text": "\nfirst", "attributes": {}},
  {"text": "\n", "attributes": {"list": "ordered"}},
  {"text": "\ntodo", "attributes": {}},
  {"text": "\n", "attributes": {"list": "unchecked"}},
  {"text": "done", "attributes": {}},
  {"text": "\n", "attributes": {"list": "checked"}},
  {"text": "\nquote", "attributes": {}},
  {"text": "\n", "attributes": {"blockquote": {}}},
  {"text": "\nconst a = 1;", "attributes": {}},
  {"text": "\n", "attributes": {"code-block": {"code-block": "js"}}},
  {"text": "\n", "attributes": {}},
  {"type": "table-embed", "attributes": {}, "table-embed": {"rows": [{"insert": {"id": "row-2eqvjye"}}, {"insert": {"id": "row-59kg24g"}}], "columns": [{"insert": {"id": "column-6ny647d"}, "attributes": {"width": "238"}}, {"insert": {"id": "column-zezmbar"}, "attributes": {"width": "238"}}], "cells": {"1:1": {"content": [{"insert": "a"}, {"insert": "\n"}], "attributes": {"colspan": "1", "rowspan": "1"}}, "1:2": {"content": [{"insert": "b"}, {"insert": "\n"}], "attributes": {"colspan": "1", "rowspan": "1"}}, "2:1": {"content": [{"insert": "1"}, {"insert": "\n"}], "attributes": {"colspan": "1", "rowspan": "1"}}, "2:2": {"content": [{"insert": "2"}, {"insert": "\n"}], "attributes": {"colspan": "1", "rowspan": "1"}}}}},
  {"text": "\n", "attributes": {}},
  {"type": "image", "attributes": {"alt": "img"}, "image": {"url": "https://example.com/a.png"}},
  {"text": "\n", "attributes": {}},
];

// probe 7: a mention without a name and an emoji
const MENTION_COMMENT: unknown = [{"text": "hey "}, {"type": "tag"}, {"text": " look "}, {"text": "😊", "type": "emoticon", "emoticon": {"code": "1f60a"}}];

const FULL_MARKDOWN = [
  '# Title',
  '',
  'plain **bold** _it_ ~~no~~ `code` [link](https://example.com)',
  '',
  '- one',
  '  - nested',
  '- two',
  '',
  '1. first',
  '',
  '- [ ] todo',
  '- [x] done',
  '',
  '> quote',
  '',
  '```js',
  'const a = 1;',
  '```',
  '',
  '| a | b |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '![img](https://example.com/a.png)',
].join('\n');

const nl = (attributes?: unknown) => ({ text: '\n', attributes });
const line = (text: string, attributes?: unknown) => [{ text }, nl(attributes)];
const ordered = (text: string, indent?: number) => line(text, { list: 'ordered', indent });
const codeLine = (text: string, language: unknown) => line(text, { 'code-block': language });
const cellOf = (...content: unknown[]) => ({ content });
const tableSeg = (rows: number, columns: number, cells: unknown) => ({
  type: 'table-embed',
  attributes: {},
  'table-embed': { rows: Array.from({ length: rows }, () => ({})), columns: Array.from({ length: columns }, () => ({})), cells },
});

const cases: Array<[string, unknown, string]> = [
  ['the full comment of the spike', FULL_COMMENT, FULL_MARKDOWN],
  ['a mention without a name and an emoji', MENTION_COMMENT, 'hey @unknown look 😊'],
  ['an unknown type with text', [{ type: 'widget', text: 'hi' }], 'hi'],
  ['an unknown type without text', [{ type: 'widget' }], '\\[widget\\]'],
  ['a single and a double break', [{ text: 'a\nb\n\nc' }], 'a\\\nb\n\nc'],
  ['blank lines at both ends', [{ text: '\n\na\n\n' }], 'a'],
  [
    'escaping, line starts included',
    [{ text: '*a* _b_ # [x] `c` ~d~ snake_case\n- item\n1. n\n> q\n===' }],
    '\\*a\\* \\_b\\_ # \\[x\\] \\`c\\` \\~d\\~ snake_case\\\n\\- item\\\n1\\. n\\\n\\> q\\\n\\===',
  ],
  [
    'marks nest link, strike, bold, italic',
    [{ text: 'x', attributes: { bold: true, italic: true, strike: true, link: 'https://a.b' } }],
    '[~~**_x_**~~](https://a.b)',
  ],
  ['code replaces bold and italic', [{ text: 'x', attributes: { code: true, bold: true, italic: true } }], '`x`'],
  ['edge spaces stay outside the marks', [{ text: 'a' }, { text: ' hi ', attributes: { bold: true } }, { text: 'b' }], 'a **hi** b'],
  ['a bang before a link', [{ text: 'wow!' }, { text: 'l', attributes: { link: 'https://a.b' } }], 'wow\\![l](https://a.b)'],
  ['a link with parentheses', [{ text: 'x', attributes: { link: 'https://e.com/a(b)' } }], '[x](https://e.com/a%28b%29)'],
  ['an unsafe link keeps its label', [{ text: 'x', attributes: { link: 'javascript:alert(1)' } }], 'x'],
  ['an unsafe image keeps its alt', [{ type: 'image', attributes: { alt: 'pic' }, image: { url: 'javascript:x' } }], 'pic'],
  ['an image with nothing', [{ type: 'image' }, { text: '(https://e.com)' }], '\\[image\\](<https://e.com>)'],
  ['a type with a line break', [{ type: 'x\n\n- y' }], '\\[x - y\\]'],
  // GFM has no way to write a backslash before a pipe inside code in a cell: the pipe would end the cell
  [
    'code with an escaped pipe in a cell is plain text',
    [tableSeg(1, 1, { '1:1': cellOf({ insert: 'a\\|b', attributes: { code: true } }) })],
    '| a\\\\\\|b |\n| --- |',
  ],
  [
    'a carriage return cannot hide the escaped pipe',
    [tableSeg(1, 1, { '1:1': cellOf({ insert: 'a\\\r|b', attributes: { code: true } }) })],
    '| a\\\\\\|b |\n| --- |',
  ],
  ['a table past the cell limit', [tableSeg(200, 200, {})], '\\[table-embed\\]'],
  ['a header of level 3', line('t', { header: 3 }), '### t'],
  ['a header past level 6 is plain', line('t', { header: 7 }), 't'],
  ['a closing hash of a header', line('t #', { header: 1 }), '# t \\#'],
  [
    'numbering per level and a clamped indent',
    [...ordered('a'), ...ordered('b', 1), ...ordered('c', 1), ...ordered('d'), ...ordered('e', 3)],
    '1. a\n   1. b\n   2. c\n2. d\n   1. e',
  ],
  ['a first item with an indent', line('x', { list: 'bullet', indent: 2 }), '- x'],
  ['a checked item under an ordered one', [...ordered('a'), ...line('b', { list: 'checked', indent: 1 })], '1. a\n   - [x] b'],
  ['a list item that starts like a heading', line('# x', { list: 'bullet' }), '- \\# x'],
  [
    'two quote lines share one quote',
    [...line('q1', { blockquote: {} }), ...line('q2', { blockquote: {} })],
    '> q1\\\n> q2',
  ],
  [
    'multi-line code keeps blank lines and raw text',
    [...codeLine('a', { 'code-block': 'js' }), ...codeLine('', { 'code-block': 'js' }), ...codeLine('**b**', { 'code-block': 'js' })],
    '```js\na\n\n**b**\n```',
  ],
  ['a language change splits the fence', [...codeLine('a', 'js'), ...codeLine('b', 'py')], '```js\na\n```\n\n```py\nb\n```'],
  ['a code block of true', codeLine('x', true), '```\nx\n```'],
  ['backticks in code', codeLine('a```b', {}), '````\na```b\n````'],
  ['a mention by user name', [{ type: 'tag', user: { username: 'Ana' }, text: '@t' }], '@Ana'],
  ['a mention by text, one at', [{ type: 'tag', text: '@bob' }], '@bob'],
  ['a mention by text without at', [{ type: 'tag', text: 'bob' }], '@bob'],
  [
    'cells with several lines and pipes',
    [
      tableSeg(2, 2, {
        '1:1': cellOf({ insert: 'h' }, { insert: '\n' }),
        '1:2': cellOf({ insert: 'a|b', attributes: { code: true } }, { insert: '\n' }, { insert: 'c' }, { insert: '\n' }),
        '2:2': cellOf({ insert: 'x|y' }, { insert: '\n' }),
      }),
    ],
    '| h | `a\\|b` c |\n| --- | --- |\n|  | x\\|y |',
  ],
  ['a table without cells', [{ type: 'table-embed', 'table-embed': { rows: [] } }], '\\[table-embed\\]'],
  ['a table that is null', [{ type: 'table-embed', 'table-embed': null }], '\\[table-embed\\]'],
  [
    'siblings after a skipped indent stay siblings',
    [...line('a', { list: 'bullet' }), ...line('b', { list: 'bullet', indent: 2 }), ...line('c', { list: 'bullet', indent: 2 })],
    '- a\n  - b\n  - c',
  ],
  ['a shallower item after a skipped indent', [...ordered('a'), ...ordered('b', 3), ...ordered('c', 2)], '1. a\n   1. b\n   2. c'],
  // an empty `- ` under a text line would read as a setext underline and make the parent a heading
  [
    'an empty item holds a space entity',
    [...line('a', { list: 'bullet' }), nl({ list: 'bullet', indent: 1 }), nl({ list: 'unchecked' })],
    '- a\n  - &nbsp;\n- [ ] &nbsp;',
  ],
  [
    'typed segments with an empty text',
    [{ type: 'image', text: '', image: { url: 'https://e.com/a.png' } }, { type: 'tag', text: '', user: { username: 'Ana' } }, { type: 'widget', text: '' }],
    '![](https://e.com/a.png)@Ana\\[widget\\]',
  ],
  ['a mention whose text has a break is one mention', [{ type: 'tag', text: 'a\nb', user: { username: 'Ana' } }], '@Ana'],
  [
    'embeds in a code line keep their label',
    [{ text: 'ping ' }, { type: 'tag', user: { username: 'Ana' } }, { type: 'image', attributes: { alt: 'pic' } }, { type: 'widget' }, nl({ 'code-block': 'js' })],
    '```js\nping @Anapic[widget]\n```',
  ],
  [
    'embeds in a cell',
    [tableSeg(1, 2, { '1:1': cellOf({ insert: { image: 'https://e.com/a.png' } }), '1:2': cellOf({ insert: { widget: {} } }) })],
    '| ![](https://e.com/a.png) | \\[widget\\] |\n| --- | --- |',
  ],
  [
    'a table beside text is a block of its own',
    [{ text: 'before' }, tableSeg(1, 1, { '1:1': cellOf({ insert: 'h' }) }), { text: 'after\n' }],
    'before\n\n| h |\n| --- |\n\nafter',
  ],
  ['a bare URL is not escaped', [{ text: 'see https://e.com/~ana/_next/a and ~x~' }], 'see <https://e.com/~ana/_next/a> and \\~x\\~'],
  ['a bare URL before another line', [{ text: 'https://e.com/x\nnext' }], '<https://e.com/x>\\\nnext'],
  ['punctuation stays outside a bare URL', [{ text: '(https://e.com/a_(b)). *https://e.com/x*!' }], '(<https://e.com/a_(b)>). \\*<https://e.com/x>\\*!'],
  ['a bare URL before a link', [{ text: 'https://e.com/a' }, { text: 'l', attributes: { link: 'https://a.b' } }], '<https://e.com/a>[l](https://a.b)'],
  [
    'a URL as the label of its link',
    [{ text: 'https://e.com/_n_/a', attributes: { link: 'https://e.com/_n_/a' } }],
    '[https://e.com/\\_n\\_/a](https://e.com/_n_/a)',
  ],
  ['a URL with brackets keeps them escaped', [{ text: 'https://e.com/](x)' }], '<https://e.com/>\\](x)'],
  ['an indented bare URL', [{ text: '  https://a.b' }], '<https://a.b>'],
  ['a bare URL with a query in brackets and a pipe', [{ text: 'https://e.com/?f[a]=1&g=x|y z' }], '<https://e.com/?f[a]=1&g=x%7Cy> z'],
  ['typed Markdown around two URLs', [{ text: '[https://a.b](https://c.d)' }], '\\[<https://a.b>\\](<https://c.d>)'],
  [
    'a bare URL in capitals, after an underscore and with www',
    [{ text: 'HTTPS://e.com/a\n_https://e.com/b\nwww.e.com/~c.\nwww.' }],
    '<HTTPS://e.com/a>\\\n\\_<https://e.com/b>\\\n[www.e.com/\\~c](http://www.e.com/~c).\\\nwww.',
  ],
  ['a typed autolink in a label', [{ text: '<https://a.b>', attributes: { link: 'https://c.d' } }], '[\\<https://a.b>](https://c.d)'],
  ['lines that would read as a table', [{ text: 'a\n:--\n| --- |' }], 'a\\\n\\:--\\\n\\| --- |'],
  [
    'malformed segments',
    [null, 5, 'x', { text: 5 }, { text: 'ok', attributes: 'bad' }, nl({ header: 'x', list: 5, 'code-block': false })],
    'ok',
  ],
];

for (const [name, segments, expected] of cases) {
  test(`commentToMarkdown: ${name}`, () => {
    assert.equal(commentToMarkdown(segments), expected);
  });
}

test('commentToMarkdown: input that is not an array gives an empty string', () => {
  for (const input of [null, undefined, 'text', 7, {}, { text: 'a' }]) assert.equal(commentToMarkdown(input), '');
  assert.equal(commentToMarkdown([]), '');
});

test('commentToMarkdown: ever deeper indents stop nesting, so the padding cannot grow with the list', () => {
  const items = Array.from({ length: 500 }, (_, indent) => line('x', { list: 'bullet', indent })).flat();
  const widest = Math.max(...commentToMarkdown(items).split('\n').map((row) => row.length));
  assert.ok(widest < 120, `the widest line has ${widest} characters`);
});
