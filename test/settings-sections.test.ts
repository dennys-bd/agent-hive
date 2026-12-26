import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftFrom } from '../src/ui/lib/settings-form.js';
import { isFormSection, SETTINGS_SECTIONS, unsavedKeys, unsavedSections, languageView } from '../src/ui/lib/settings-sections.js';

const saved = draftFrom({ configured: false, home: '/home', language: 'pt', tools: [], agents: [{ agent: 'claude', available: true }] });

test('unsavedKeys lists the draft keys that differ from the saved draft; a value typed back is no change (#510)', () => {
  assert.deepEqual(unsavedKeys(saved, saved), []);
  assert.deepEqual(unsavedKeys(saved, { ...saved, branch: 'x/{id}', theme: 'dark' }).sort(), ['branch', 'theme']);
  assert.deepEqual(unsavedKeys(saved, { ...saved, branch: saved.branch }), [], 'typed back');
  const workspaces = saved.workspaces.map((p) => ({ ...p, setup: 'RUN pnpm i' }));
  assert.deepEqual(unsavedKeys(saved, { ...saved, workspaces }), ['workspaces'], 'a row edit is one change of its key');
});

test('unsavedSections names each section with a change once, in the nav order (#510)', () => {
  assert.deepEqual(unsavedSections(['theme', 'branch', 'trustedDomains', 'consoleLines']), ['execution', 'app']);
  assert.deepEqual(unsavedSections(['workspaces']), ['workspaces']);
  assert.deepEqual(unsavedSections(['shortcuts', 'rules', 'stages', 'prefix']), ['flow', 'rules', 'shortcuts']);
  assert.deepEqual(unsavedSections(['onClose']), ['app']);
  assert.deepEqual(unsavedSections(['notifications']), ['app'], '#199');
  assert.deepEqual(unsavedSections(['checkUpdates']), ['app'], '#1165');
  assert.deepEqual(unsavedSections(['defaultAgent']), ['execution'], '#516');
  assert.deepEqual(unsavedSections(['fileIcons']), ['app'], '#754');
  assert.deepEqual(unsavedSections(['sidebarsPerView']), ['app'], '#821');
  assert.deepEqual(unsavedSections(['signals']), ['rules'], '#727');
  assert.deepEqual(unsavedSections([]), []);
});

test('mcp and variables follow execution and, as maintenance, are no form sections (#1262)', () => {
  const at = SETTINGS_SECTIONS.indexOf('execution');
  assert.deepEqual(SETTINGS_SECTIONS.slice(at, at + 4), ['execution', 'mcp', 'variables', 'rules']);
  assert.deepEqual(SETTINGS_SECTIONS.filter((s) => !isFormSection(s)), ['mcp', 'variables', 'maintenance']);
});

test('the editor section (#749, #780) follows app in the nav and owns the editor draft key', () => {
  assert.deepEqual(SETTINGS_SECTIONS.slice(6, 9), ['app', 'editor', 'shortcuts']);
  assert.deepEqual(unsavedSections(['editor', 'theme']), ['app', 'editor']);
});


test('a group\'s choice marks execution unsaved; choosing back the saved one is no change (#964)', () => {
  const picked = { ...saved, accounts: { ...saved.accounts, github: 'alice' } };
  assert.deepEqual(unsavedKeys(saved, picked), ['accounts']);
  assert.deepEqual(unsavedSections(unsavedKeys(saved, picked)), ['execution']);
  assert.deepEqual(unsavedKeys(saved, { ...picked, accounts: { ...picked.accounts, github: '' } }), [], 'back on the machine\'s login');
});

test('a language opened for a distro carries it; for this computer, or for none, the view has no machine (#1347)', () => {
  assert.deepEqual(languageView('python', 'wsl:Debian'), { section: 'editor', language: 'python', machine: 'wsl:Debian' });
  assert.deepEqual(languageView('python', 'local'), { section: 'editor', language: 'python' });
  assert.deepEqual(languageView('python'), { section: 'editor', language: 'python' });
});
