// Each install kind's steps (#780), filling the temp folder the installer renames into place: npm into a prefix, go install into GOBIN, a
// GitHub asset unpacked, a .vsix's data files extracted. Every step is a program with argv, run through ctx.run.
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, readFile, rm } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import type { Latest } from './editor-fetch.js';
import { envValue } from './exec-path.js';
import type { Arch, ServerDef } from './languages.js';

export interface StepContext {
  tmp: string; // the temp folder the install fills
  arch: Arch;
  platform: NodeJS.Platform; // the asset's and the binary's names (#635)
  env: NodeJS.ProcessEnv; // the daemon's (#780)
  run(command: string, args: string[], options?: { env?: NodeJS.ProcessEnv; cwd?: string }): Promise<string>; // stdout; stderr goes to the log; a failure throws its last line
  download(url: string, file: string): Promise<void>;
}

// A package that carries its own spec (typescript@6) is installed as written; a bare name gets @latest
const withVersion = (pkg: string): string => (pkg.indexOf('@', 1) > 0 ? pkg : `${pkg}@latest`);

/** npm's packages into the temp prefix (#780), without their install scripts (none of the catalog's servers needs one: catalog-check.md); the version is the one npm put there. */
export async function npmStep(def: ServerDef, ctx: StepContext): Promise<string> {
  const packages = def.packages ?? [def.source];
  await ctx.run('npm', ['install', '--prefix', ctx.tmp, '--no-audit', '--no-fund', '--ignore-scripts', ...packages.map(withVersion)]);
  const manifest: unknown = JSON.parse(await readFile(join(ctx.tmp, 'node_modules', def.source, 'package.json'), 'utf8'));
  const version = typeof manifest === 'object' && manifest !== null ? (manifest as { version?: unknown }).version : undefined;
  if (typeof version !== 'string') throw new Error(`${def.source}: no version in its package.json`);
  return version;
}

/** go install of the module into the temp folder's bin (#780); the version is the proxy's latest, looked up just before. */
export async function toolchainStep(def: ServerDef, latest: Latest, ctx: StepContext): Promise<string> {
  await ctx.run('go', ['install', `${def.source}@latest`], { env: { ...ctx.env, GOBIN: join(ctx.tmp, 'bin') } });
  return latest.version;
}

const GZ = '.gz';

// Windows' own bsdtar, which reads a zip (#635): a Git for Windows may have no unzip.exe (2.56.1(2) on CI's image had none), and Git's GNU
// tar, found first as `tar`, reads no zip. Its full path, as cmd.exe's is found (exec-path.ts)
export function systemTar(env: NodeJS.ProcessEnv): string {
  const root = envValue(env, 'SYSTEMROOT');
  return win32.join(root !== undefined && win32.isAbsolute(root) ? root : 'C:\\Windows', 'System32', 'tar.exe');
}

// A zip's three uses, by unzip or, on win32, by bsdtar from inside the folder with bare names, as the .tar.gz step runs
const zip = {
  extract: (ctx: StepContext, file: string, entries: string[] = []): Promise<string> => (ctx.platform === 'win32'
    ? ctx.run(systemTar(ctx.env), ['-xf', file, '-C', '.', ...entries], { cwd: ctx.tmp })
    : ctx.run('unzip', ['-q', join(ctx.tmp, file), ...entries, '-d', ctx.tmp])),
  list: (ctx: StepContext, file: string): Promise<string> => (ctx.platform === 'win32'
    ? ctx.run(systemTar(ctx.env), ['-tf', file], { cwd: ctx.tmp })
    : ctx.run('unzip', ['-Z1', join(ctx.tmp, file)])),
  read: (ctx: StepContext, file: string, entry: string): Promise<string> => (ctx.platform === 'win32'
    ? ctx.run(systemTar(ctx.env), ['-xOf', file, entry], { cwd: ctx.tmp })
    : ctx.run('unzip', ['-p', join(ctx.tmp, file), entry])),
};

// A lone binary straight into bin/<binary> (.exe on win32), executable. node:zlib on every OS: Git's gunzip is a sh script that execFile
// cannot start (#635); the mode is a no-op on Windows
async function gunzipBinary(file: string, binary: string, ctx: StepContext): Promise<void> {
  const bin = join(ctx.tmp, 'bin');
  const target = join(bin, ctx.platform === 'win32' ? `${binary}.exe` : binary);
  await mkdir(bin, { recursive: true });
  await pipeline(createReadStream(file), createGunzip(), createWriteStream(target));
  await chmod(target, 0o755);
}

/** The platform's release asset, downloaded and unpacked with tar or unzip (Windows' bsdtar on win32), a lone .gz with node:zlib (#780, #635). */
export async function githubStep(def: ServerDef, latest: Latest, ctx: StepContext): Promise<string> {
  const asset = def.asset?.(latest.version, ctx.arch, ctx.platform) ?? '';
  if (latest.url === undefined || asset === '') throw new Error(`${def.id}: no asset to download`);
  const file = join(ctx.tmp, asset);
  await ctx.download(latest.url, file);
  // From inside the folder with bare names: Git's GNU tar reads C:\… as a remote host, and bsdtar takes the same argv (#635)
  if (asset.endsWith('.tar.gz')) await ctx.run('tar', ['-xzf', asset, '-C', '.'], { cwd: ctx.tmp });
  else if (asset.endsWith('.zip')) await zip.extract(ctx, asset);
  else if (asset.endsWith(GZ)) await gunzipBinary(file, def.binaries[0], ctx);
  else throw new Error(`${asset}: not a .tar.gz, .zip or .gz`);
  await rm(file, { force: true });
  return latest.version;
}

const MANIFEST = 'extension/package.json';
const VSIX = 'package.vsix';
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const pathsAt = (list: unknown, key: string): string[] =>
  (Array.isArray(list) ? list : []).flatMap((entry) => (isRecord(entry) && typeof entry[key] === 'string' ? [entry[key] as string] : []));

/** The data files a package's manifest names (#780): each grammar's path and each language's configuration. */
export function dataFiles(manifest: unknown): { grammars: string[]; configurations: string[] } {
  const contributes = isRecord(manifest) && isRecord(manifest.contributes) ? manifest.contributes : {};
  return { grammars: pathsAt(contributes.grammars, 'path'), configurations: pathsAt(contributes.languages, 'configuration') };
}

/** A manifest path as its .vsix entry (#780): under extension/ once normalised, or refused. */
export function inExtension(path: string): string {
  if (/[*?[\]\\]/.test(path)) throw new Error(`${path}: has a character unzip reads as a wildcard`); // unzip and bsdtar glob their names
  const entry = posix.normalize(posix.join('extension', path));
  if (!entry.startsWith('extension/') || entry.split('/').includes('..')) throw new Error(`${path}: leaves extension/`);
  return entry;
}

/** A .vsix's package.json and the files it names, nothing else (#780): no code of the extension is ever extracted. */
export async function openVsxStep(latest: Latest, ctx: StepContext): Promise<string> {
  if (latest.url === undefined) throw new Error('no .vsix to download');
  const vsix = join(ctx.tmp, VSIX);
  await ctx.download(latest.url, vsix);
  const entries = new Set((await zip.list(ctx, VSIX)).split('\n').map((e) => e.trim()));
  const { grammars, configurations } = dataFiles(JSON.parse(await zip.read(ctx, VSIX, MANIFEST)));
  if (grammars.length === 0) throw new Error('the package names no grammar');
  const paths = [...new Set([...grammars, ...configurations].map(inExtension))];
  const missing = paths.find((p) => !entries.has(p));
  if (missing !== undefined) throw new Error(`${missing}: named in package.json, not in the .vsix`);
  await zip.extract(ctx, VSIX, [MANIFEST, ...paths]);
  await rm(vsix, { force: true });
  return latest.version;
}
