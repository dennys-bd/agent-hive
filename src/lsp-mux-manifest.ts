// The LSP mux's manifest (F5F62API-1): written beside a workspace's .lsp.json by worker-lsp.ts, read by lsp-mux-main.ts at every start.
// Strict: the same build writes and reads it, and a shape the mux does not know must never start half a mux.
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** The mux's script in the compiled output, beside run.js (dist/src/): resolved as the daemon's RUN_JS is. */
export const LSP_MUX_JS: string = fileURLToPath(new URL('./lsp-mux-main.js', import.meta.url));

const launch = z.strictObject({ command: z.string().min(1), args: z.array(z.string()) });
const checker = z.strictObject({
  id: z.string().regex(/^[a-z][a-z-]*$/),
  hive: launch.optional(), // the Hive's install, absolute, extra args appended
  project: z.strictObject({ candidates: z.array(z.string().min(1)).min(1), args: z.array(z.string()) }).optional(), // the worktree's own copy
}).refine((c) => c.hive !== undefined || c.project !== undefined);
const manifest = z.strictObject({ primary: launch, checkers: z.array(checker).min(1) });

export type MuxLaunch = z.infer<typeof launch>;
export type MuxChecker = z.infer<typeof checker>;
export type MuxManifest = z.infer<typeof manifest>;

export const muxManifestName = (binary: string): string => `mux-${binary}.json`;

/** The manifest, or one line saying why not; the line names a field's path, never a value. */
export function parseManifest(text: string): MuxManifest | { failure: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { failure: 'the manifest is not JSON' };
  }
  const parsed = manifest.safeParse(raw);
  return parsed.success ? parsed.data : { failure: `the manifest is not one the mux reads (${parsed.error.issues[0]?.path.join('.') ?? 'root'})` };
}
