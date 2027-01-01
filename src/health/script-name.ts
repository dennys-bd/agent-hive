// The one thing of a command line that leaves the worker (#978): the name of the script an interpreter runs. The rest may hold a secret, so
// every doubt here ends in no name. No import: a distro's helper will load it (#979).

const INTERPRETER = /^(?:node|bun|deno|python[\d.]*|ruby|perl)$/i;
const SCRIPT = /[\\/]|\.(?:[cm]?[jt]s|py|rb|pl)$/i;
const EXTENSION = /\.(?:[cm]?[jt]s|py|rb|pl)$/i;
const CODE = /^(?:-[^-]*[epcE]|--eval|--print|eval$)/; // what follows, or is glued to it, is code
const VALUED = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '-C', '--conditions', '--max-old-space-size', '-W', '-X']);
const SAFE = /^[\w.@+-]{1,64}$/;

// node_modules/.bin/../vitest/vitest.mjs is how pnpm's shims name a script
function resolved(path: string): string[] {
  const parts: string[] = [];
  for (const part of path.split(/[\\/]+/)) {
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts;
}

function nameOf(path: string): string | undefined {
  const parts = resolved(path);
  const at = parts.lastIndexOf('node_modules');
  const inside = at < 0 ? undefined : parts[at + 1];
  if (inside !== undefined && inside !== '.bin') return inside.startsWith('@') ? parts[at + 2] : inside;
  return parts.at(-1)?.replace(EXTENSION, '');
}

function scriptIn(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    if (word === '-m') return argv[i + 1];
    if (CODE.test(word)) return undefined;
    if (VALUED.has(word)) i += 1;
    // the first plain word is the script's place: past it, with a path or not, the words are the program's own and may be a secret
    else if (!word.startsWith('-')) return SCRIPT.test(word) ? nameOf(word) : undefined;
  }
  return undefined;
}

/** What `name` runs, by its package's or its file's name; undefined for a program that is no interpreter and for anything doubtful. */
export function scriptName(name: string, argv: readonly string[]): string | undefined {
  if (!INTERPRETER.test(name)) return undefined;
  const script = scriptIn(argv);
  return script !== undefined && SAFE.test(script) ? script : undefined;
}
