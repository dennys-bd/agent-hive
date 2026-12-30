// Names the module behind each error toast in hive.log. The bundle is minified, so a stack says nothing at run time, and an argument at each
// call could be forgotten: the build writes it into the import instead. Only vite.config.ts uses it, so tests see the source as written.
const UI = '/src/ui/';
const SOURCE = /\.tsx?$/;
const WRAPPER = 'lib/toast';
const ANY_IMPORT = /(?:from|import)\s*\(?\s*['"][^'"]*\/toast(?:\.[jt]s)?['"]/g;
const ONE_FORM = /^import \{ toast \} from '([^']*\/toast(?:\.js)?)';$/m;

/** The module's code with its toast stamped; undefined when it imports none. Throws on a form it cannot rewrite. */
export function stampToast(code, id) {
  const path = id.split('?')[0].replaceAll('\\', '/');
  const at = path.lastIndexOf(UI);
  if (at < 0 || !SOURCE.test(path)) return undefined;
  const module = path.slice(at + UI.length).replace(SOURCE, '');
  if (module === WRAPPER) return undefined;
  const imports = code.match(ANY_IMPORT) ?? [];
  if (imports.length === 0) return undefined;
  if (imports.length > 1 || !ONE_FORM.test(code)) {
    throw new Error(`toast-origin: ${module} must import toast once, as: import { toast } from '@/lib/toast';`);
  }
  // On the one line, so every line number of the module holds
  return code.replace(ONE_FORM, (_line, from) => `import { toastFrom } from '${from}'; const toast = toastFrom('${module}');`);
}

/** pre: before the TypeScript transform, which rewrites the imports. */
export function toastOrigin() {
  return {
    name: 'hive:toast-origin',
    enforce: 'pre',
    transform(code, id) {
      const stamped = stampToast(code, id);
      return stamped === undefined ? undefined : { code: stamped, map: null };
    },
  };
}
