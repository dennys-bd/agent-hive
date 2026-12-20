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
