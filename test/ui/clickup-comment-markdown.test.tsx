import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import { commentToMarkdown } from '../../src/sources/clickup-comments';
import { IssueMarkdown } from '../../src/ui/components/IssueMarkdown';

// The node tests compare the Markdown's text, which cannot show how the app's parser reads it
const html = (segments: unknown) => render(<IssueMarkdown text={commentToMarkdown(segments)} />).container;
const nl = (attributes: Record<string, unknown>) => ({ text: '\n', attributes });

test('a bare URL before another line keeps its address and the line break', () => {
  const view = html([{ text: 'https://e.com/~ana/_x_/a\nnext' }]);
  expect(view.querySelector('a')?.getAttribute('href')).toBe('https://e.com/~ana/_x_/a');
  expect(view.querySelector('br')).not.toBeNull();
  expect(view.textContent).not.toContain('\\');
});

test('www and capitalised URLs, brackets and pipes keep their address', () => {
  const view = html([{ text: 'www.e.com/~a\nHTTPS://e.com/b\nhttps://e.com/?f[a]=1\nhttps://e.com/a|b\nend' }]);
  expect([...view.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
    'http://www.e.com/~a',
    'HTTPS://e.com/b',
    'https://e.com/?f%5Ba%5D=1',
    'https://e.com/a%7Cb',
  ]);
  expect(view.querySelectorAll('br')).toHaveLength(4);
});

test('a URL as the label of its link shows as it was typed', () => {
  const view = html([{ text: 'https://e.com/_x_/~a~', attributes: { link: 'https://e.com/_x_/~a~' } }]);
  expect(view.textContent?.trim()).toBe('https://e.com/_x_/~a~');
  expect(view.querySelectorAll('a')).toHaveLength(1);
});

test('an empty nested item leaves its parent a list item, and an empty check item its box', () => {
  const view = html([{ text: 'a' }, nl({ list: 'bullet' }), nl({ list: 'bullet', indent: 1 }), nl({ list: 'unchecked' })]);
  expect(view.querySelector('h1, h2')).toBeNull();
  expect(view.querySelectorAll('li')).toHaveLength(3);
  expect(view.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
});

test('code holding an escaped pipe stays inside its cell', () => {
  const cell = (insert: string, attributes = {}) => ({ content: [{ insert, attributes }] });
  const cells = { '1:1': cell('h'), '1:2': cell('i'), '2:1': cell('a\\|[x](https://e.com)', { code: true }), '2:2': cell('second') };
  const view = html([{ type: 'table-embed', 'table-embed': { rows: [{}, {}], columns: [{}, {}], cells } }]);
  expect([...view.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['a\\|[x](https://e.com)', 'second']);
});
