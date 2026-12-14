import { beforeEach, expect, test } from 'vitest';
import { parseTemplate } from '../../src/template';
import { defaultShown, draftOf, globalWrite, headerEdit } from '@/components/plugins/variable-draft';
import { setLanguage } from '@/i18n';

const TEXT = '---\nvariables:\n  lang: { values: [en, pt], default: en }\n---\n{{ lang }}\n';
const [LANG] = parseTemplate(TEXT).variables;

beforeEach(() => setLanguage('en'));

test('a draft starts from the global value, and an empty workspace field falls back to it, else to the default (#1173)', () => {
  const draft = draftOf(LANG, ['a'], {}, { lang: 'pt' });
  expect(draft.global).toBe('pt');
  expect(defaultShown(draft)).toBe('pt');
  expect(defaultShown(draftOf(LANG, ['a'], {}, {}))).toBe('en');
});

test('changing the global value writes it through the route and edits no header (#1173)', () => {
  const before = draftOf(LANG, ['a'], {}, {});
  const after = { ...before, global: 'pt' };
  expect(globalWrite(after, before)).toEqual({ value: 'pt' });
  expect(headerEdit(TEXT, after, before, ['a'], LANG)).toBeUndefined();
  expect(globalWrite({ ...after, global: '' }, after)).toEqual({ value: undefined });
  expect(globalWrite(before, before)).toBeUndefined();
});

test('a new declaration still writes its default into the header (#1173)', () => {
  const draft = { ...draftOf(undefined, ['a'], {}), name: 'dir', fallback: 'docs' };
  const edit = headerEdit('---\nvariables: {}\n---\n', draft, draft, ['a'], undefined);
  expect(typeof edit === 'object' && edit.ok ? edit.text : '').toContain('default: docs');
});
