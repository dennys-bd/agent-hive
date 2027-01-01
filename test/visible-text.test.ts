import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasHidden, visibleText } from '../src/ui/lib/visible-text.js';

// Text an agent wrote, shown where the user decides on it (#1411)
test('a character that does not show reads as its code point, and the rest stays as it is (#1411)', () => {
  assert.equal(visibleText('a\u202Eb\u200Bc\u{E0041}d\u3164e\u2800f\rg\u{E0100}'), 'a⟨U+202E⟩b⟨U+200B⟩c⟨U+E0041⟩d⟨U+3164⟩e⟨U+2800⟩f⟨U+000D⟩g⟨U+E0100⟩');
  assert.equal(visibleText('pnpm\u00A0lint\u3000x'), 'pnpm⟨U+00A0⟩lint⟨U+3000⟩x', 'a space that a shell does not split on');
  const plain = 'RUN  pnpm install\t&& echo "olá, 世界 🐝"\nCOPY .env';
  assert.equal(visibleText(plain), plain);
  assert.deepEqual([hasHidden('a\u2066b'), hasHidden(plain)], [true, false]);
});
