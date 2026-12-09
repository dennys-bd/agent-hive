// Copilot's own copy of a workspace's plugin folder (#1130). Copilot Free fails every dispatch of an agent file that names a model (#1125's
// probes K1 to K4), so the copy carries no model: line, while the folder Claude loads keeps its own. Written and removed with the folder, as
// Codex's copy is (#934, #316).
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const COPY_DIR = '.copilot'; // <parent>/.copilot/<folder>: a dot entry, so the render's sweep never takes it for a workspace's folder
const AGENTS_DIR = 'agents';
const AGENT_SUFFIX = '.md';
const FENCE = '---';
const MODEL_LINE = /^model:/; // a top-level key only: an indented line belongs to a nested value

/** A plugin folder's Copilot copy: <home>/plugins/<ws> -> <home>/plugins/.copilot/<ws>. */
export const copilotPluginDir = (pluginDir: string): string => join(dirname(pluginDir), COPY_DIR, basename(pluginDir));

/** An agent file without the model: line of its frontmatter; the body, a later model: line included, stays byte for byte. */
export function withoutModel(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'; // a CRLF checkout keeps its line ends
  const lines = text.split(eol);
  const end = lines[0] === FENCE ? lines.indexOf(FENCE, 1) : -1;
  if (end < 0) return text;
  return lines.filter((line, i) => i === 0 || i >= end || !MODEL_LINE.test(line)).join(eol);
}

// A folder with no agents folder has nothing to strip
async function agentFiles(dir: string): Promise<string[]> {
  const files = await readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  return files.filter((file) => file.endsWith(AGENT_SUFFIX)).map((file) => join(dir, file));
}

/** Wiped and rewritten on every render of the folder, so a skill or an agent it no longer has stops existing in the copy too. */
export async function prepareCopilotWorkspace(pluginDir: string): Promise<void> {
  const copy = copilotPluginDir(pluginDir);
  await rm(copy, { recursive: true, force: true });
  await cp(pluginDir, copy, { recursive: true });
  const files = await agentFiles(join(copy, AGENTS_DIR));
  await Promise.all(files.map(async (file) => writeFile(file, withoutModel(await readFile(file, 'utf8')))));
}

/** A removed workspace's Copilot copy. */
export async function removeCopilotWorkspace(pluginDir: string): Promise<void> {
  await rm(copilotPluginDir(pluginDir), { recursive: true, force: true });
}
