import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MESSAGES as messages } from '../src/ui/i18n.js';

// #1181: the copy the UI builds from a trigger's name, for the wait's four triggers, in both languages with the design's words
const KEYS = ['passed', 'ciFailed', 'changesRequested', 'merged'].flatMap((t) => [
  `flow.trigger.${t}`, `settings.transitions.when.${t}`, `settings.transitions.when.${t}.hint`, `settings.transitions.prompt.hint.${t}`,
]);

test('every wait trigger has its pill, its "when" with a hint and its prompt hint in English and Portuguese (#1181)', () => {
  for (const key of [...KEYS, 'settings.stages.action.wait']) {
    for (const lang of ['en', 'pt'] as const) assert.ok((messages[lang] as Record<string, string>)[key]?.trim(), `${lang} ${key}`);
  }
});

test('the pills read the design\'s words (#1181)', () => {
  const pill = (lang: 'en' | 'pt', t: string) => (messages[lang] as Record<string, string>)[`flow.trigger.${t}`];
  assert.deepEqual(['passed', 'ciFailed', 'changesRequested', 'merged'].map((t) => pill('en', t)), ['passed', 'CI failed', 'changes requested', 'merged']);
  assert.deepEqual(['passed', 'ciFailed', 'changesRequested', 'merged'].map((t) => pill('pt', t)), ['passou', 'CI falhou', 'mudanças pedidas', 'mergeado']);
});

test('the "when" of a wait\'s triggers reads as the design draws it, in both languages (#1187)', () => {
  const when = (lang: 'en' | 'pt', suffix = '') => ['passed', 'ciFailed', 'changesRequested', 'merged'].map((t) => (messages[lang] as Record<string, string>)[`settings.transitions.when.${t}${suffix}`]);
  assert.deepEqual(when('pt'), ['quando a espera passa', 'quando o CI falha', 'quando pedem mudanças', 'quando o PR é mergeado']);
  assert.deepEqual(when('pt', '.hint'), [
    'automática: todas as condições da espera passaram', 'automática: na hora, sem esperar as outras condições',
    'automática: na hora, sem esperar as outras condições', 'automática: na hora, à frente das outras condições',
  ]);
  assert.deepEqual(when('en'), ['when the wait passes', 'when CI fails', 'when changes are requested', 'when the PR is merged']);
  assert.ok(when('en', '.hint').every((hint) => hint.startsWith('automatic: ')));
});

test('no copy names a gate or a wait-for-CI action, and the signal table names the wait (#1187, #1191)', () => {
  for (const key of ['settings.stages.gate.note', 'settings.stages.action.gate', 'settings.stages.meta.gate', 'settings.stages.action.waitForCi']) {
    assert.equal(key in messages.en || key in messages.pt, false, key);
  }
  assert.deepEqual([messages.en['settings.stages.meta.approval'], messages.pt['settings.stages.meta.approval']], ['waits for approval', 'aguarda aprovação']);
  assert.match(messages.en['settings.signal.workerless.hint'], /^wait, delete activity/);
  assert.match(messages.pt['settings.signal.workerless.hint'], /^aguardar, excluir atividade/);
});
