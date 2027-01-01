// The one thing of a command line that leaves the worker (#978): the name of the script an interpreter runs. The rest may hold a secret, so
// every doubt here ends in no name. No import: a distro's helper will load it (#979).

// Each interpreter's flags that stand before a script: alone, or with their value as the next word. Any other flag ends the search: it may take a
// value this list does not know, or say that the script is the code after it (-e) or the input (-)
interface Flags { alone: RegExp; valued: ReadonlySet<string>; module?: true }
const JS_ALONE = /^--(?:(?!eval|print)[\w-]+=.*|enable-source-maps|expose-gc|inspect|inspect-brk|no-deprecation|no-warnings|experimental-strip-types|experimental-transform-types|experimental-vm-modules|preserve-symlinks|preserve-symlinks-main|trace-deprecation|trace-uncaught|trace-warnings|test|watch|bun|hot|smol)$/;
const JS: Flags = { alone: JS_ALONE, valued: new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '-C', '--conditions', '--preload']) };
const INTERPRETERS: readonly [RegExp, Flags][] = [
  [/^(?:node|bun|deno)$/i, JS],
  [/^python[\d.]*$/i, { alone: /^-[bBdEiIOPqRsSuvx]+$/, valued: new Set(['-W', '-X']), module: true }],
  [/^ruby$/i, { alone: /^-[vwW]$/, valued: new Set(['-I', '-r']) }],
  [/^perl$/i, { alone: /^-[tTuUwWX]+$/, valued: new Set(['-I']) }],
];
const SCRIPT = /[\\/]|\.(?:[cm]?[jt]s|py|rb|pl)$/i;
const EXTENSION = /\.(?:[cm]?[jt]s|py|rb|pl)$/i;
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

function scriptIn(argv: readonly string[], { alone, valued, module }: Flags): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    if (module && word.startsWith('-m')) return word === '-m' ? argv[i + 1] : word.slice(2);
    if (valued.has(word)) i += 1;
    // the first plain word is the script's place: past it, with a path or not, the words are the program's own and may be a secret
    else if (!word.startsWith('-')) return SCRIPT.test(word) ? nameOf(word) : undefined;
    else if (!alone.test(word)) return undefined;
  }
  return undefined;
}

/** What `name` runs, by its package's or its file's name; undefined for a program that is no interpreter and for anything doubtful. */
export function scriptName(name: string, argv: readonly string[]): string | undefined {
  const flags = INTERPRETERS.find(([pattern]) => pattern.test(name))?.[1];
  const script = flags === undefined ? undefined : scriptIn(argv, flags);
  return script !== undefined && SAFE.test(script) ? script : undefined;
}
