// What the Hive copies into a distro, which has no node_modules: the helper (#941, #945), dist/wsl-helper.mjs, whose only imports are node:
// modules, and the LSP mux (#1348), dist/wsl-lsp-mux.mjs. vite's own build() with no config file: vite.config.ts is the dashboard's.
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const HELPER_FILE = 'wsl-helper.mjs';
export const LSP_MUX_FILE = 'wsl-lsp-mux.mjs';

const bundle = (entry, file, outDir) => build({
  root: ROOT,
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  build: {
    ssr: entry,
    outDir,
    emptyOutDir: false, // dist already holds tsc's output and the dashboard
    target: 'node24',
    minify: false,
    sourcemap: false,
    rolldownOptions: {
      external: [/^node:/],
      output: { format: 'es', entryFileNames: file },
    },
  },
  ssr: { target: 'node', noExternal: true }, // every module inlined; only Node's own stay an import
});

// outDir: dist by default; a test hands a temp folder of its own, so two test files never build into one file at once
export async function buildWslHelper(outDir = 'dist') {
  // a build each: two entries of one build would share a chunk, and each file is copied alone
  await bundle('src/wsl/helper-main.ts', HELPER_FILE, outDir);
  await bundle('src/lsp-mux-main.ts', LSP_MUX_FILE, outDir);
}

if (import.meta.main) await buildWslHelper(process.argv[2]);
