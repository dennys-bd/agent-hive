import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as ToastOrigin from '../scripts/toast-origin.mjs';

// .mjs files are not copied to dist/: this file, run from dist/test/, climbs back to the repo's scripts/ (#624)
const { stampToast, toastOrigin }: typeof ToastOrigin = await import(new URL('../../scripts/toast-origin.mjs', import.meta.url).href);
const UI = fileURLToPath(new URL('../../src/ui', import.meta.url));

test('both import forms become a toast that names the module, on the same line', () => {
  const code = "import { a } from './a.js';\nimport { toast } from '@/lib/toast';\nimport { b } from './b.js';\n";
  assert.equal(
    stampToast(code, '/repo/src/ui/hooks/use-review.ts'),
    "import { a } from './a.js';\nimport { toastFrom } from '@/lib/toast'; const toast = toastFrom('hooks/use-review');\nimport { b } from './b.js';\n",
  );
  assert.equal(stampToast("import { toast } from './toast.js';\n", '/repo/src/ui/lib/machines.ts'), "import { toastFrom } from './toast.js'; const toast = toastFrom('lib/machines');\n");
});

test('a Windows id, a query and CRLF line ends name the module the same way', () => {
  const stamped = stampToast("import { toast } from '@/lib/toast';\r\nconst x = 1;\r\n", 'C:\\repo\\src\\ui\\components\\DetailMenu.tsx?v=1');
  assert.equal(stamped, "import { toastFrom } from '@/lib/toast'; const toast = toastFrom('components/DetailMenu');\r\nconst x = 1;\r\n");
});

test('the wrapper itself, a module with no toast and one outside src/ui are left alone', () => {
  assert.equal(stampToast("import { toast as base } from 'sonner';", '/repo/src/ui/lib/toast.ts'), undefined);
  assert.equal(stampToast("import { x } from '@/lib/refusal-toast';", '/repo/src/ui/app-setup.tsx'), undefined);
  assert.equal(stampToast("import { toast } from '@/lib/toast';", '/repo/src/other/x.ts'), undefined);
  assert.equal(stampToast("@import './toast';", '/repo/src/ui/index.css'), undefined);
});

test('any other form throws and names the module, so no origin is lost in silence', () => {
  const forms = [
    "import { toast as t } from '@/lib/toast';", "import { ERROR_TOAST_MS, toast } from './toast.js';", 'import { toast } from "@/lib/toast";',
    "export { toast } from './toast.js';", "const m = await import('@/lib/toast');", "import { toast } from '@/lib/toast';\nexport { toast as again } from '@/lib/toast';",
  ];
  for (const code of forms) assert.throws(() => stampToast(code, '/repo/src/ui/lib/x.ts'), /lib\/x must import toast once/, code);
});

test('every module under src/ui that imports toast gets its own path, one the server accepts', () => {
  const files = readdirSync(UI, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file));
  const stamped = files.flatMap((file) => {
    const code = stampToast(readFileSync(join(UI, file), 'utf8'), join(UI, file));
    return code === undefined ? [] : [{ file, origin: /const toast = toastFrom\('([^']+)'\);/.exec(code)?.[1] ?? '' }];
  });
  assert.ok(stamped.length > 60, `only ${stamped.length} modules`);
  for (const { file, origin } of stamped) {
    assert.equal(origin, file.replaceAll('\\', '/').replace(/\.tsx?$/, ''));
    assert.match(origin, /^[\w./-]{1,120}$/);
  }
});

test('the plugin runs before the TypeScript transform and answers nothing for a module it leaves alone', () => {
  const plugin = toastOrigin();
  assert.equal(plugin.enforce, 'pre');
  assert.equal(plugin.transform('const x = 1;', '/repo/src/ui/a.ts'), undefined);
  assert.match(plugin.transform("import { toast } from '@/lib/toast';", '/repo/src/ui/a.ts')?.code ?? '', /toastFrom\('a'\)/);
});
