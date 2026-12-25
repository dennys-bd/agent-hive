// The draw.io webapp (#955): downloads the pinned draw.war, kept in a cache every checkout shares (#1361), checks its SHA-256 and unpacks a
// pruned copy into vendor/drawio/, which git ignores and the /drawio/ route serves. Plain Node with no dependency, so install, build and CI
// run the same file on every OS: yauzl would be a new dependency, and the system's tar or unzip cannot open a zip on every Linux.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { crc32, inflateRawSync } from 'node:zlib';

// One place to bump: the release, its asset and the asset's SHA-256, recorded from the downloaded war
export const DRAWIO_PIN = Object.freeze({
  version: '32.6.10',
  url: 'https://github.com/jgraph/drawio/releases/download/v32.6.10/draw.war',
  sha256: 'a57b06b3b6a876a351dacfe65d027d9509319cd030e9bacf6ae04a034d66a38f',
});

// Path prefixes never inflated, from the v32.6.10 listing: what the embed (index.html?embed=1&offline=1) never loads; what is left is
// about 57.7 MB
export const PRUNED = Object.freeze([
  'WEB-INF/', 'META-INF/', 'templates/', // the servlet's own files and the diagram templates
  'connect/', // the Atlassian Connect add-on
  'js/diagramly/', 'js/grapheditor/', // the unminified sources: only dev=1 loads them, production loads js/app.min.js
  'js/integrate.min.js', 'js/viewer.min.js', 'js/viewer-static.min.js', // the integration and viewer bundles
  'teams.html', 'onedrive3.html', 'monday-app-association.json', 'vsdxImporter.html', // the Teams, OneDrive and monday integrations, the VSDX importer
]);

const STAMP = '.hive-drawio';
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const SKIP_ENV = 'HIVE_SKIP_DRAWIO';
// older than any download can run: its holder is gone, whatever process now has its pid
const LOCK_STALE_MS = DOWNLOAD_TIMEOUT_MS + 60 * 1000;
const LOCK_POLL_MS = 200;
const LOCK_DENIALS = 10;
const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIZE = 20;
const MAX_COMMENT = 0xffff;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const ZIP64_COUNT = 0xffff;
const ZIP64_MARK = 0xffffffff;
const ENCRYPTED = 0x1;
const STORED = 0;
const DEFLATED = 8;

const fail = (message) => {
  throw new Error(`draw.war: ${message}`);
};

// The central directory's place: the end record sits in the last 22 bytes before a comment of at most 64 KiB
function directory(buffer) {
  if (buffer.length < EOCD_SIZE) fail('no end of central directory record');
  const floor = Math.max(0, buffer.length - EOCD_SIZE - MAX_COMMENT);
  let end = buffer.length - EOCD_SIZE;
  while (end >= floor && buffer.readUInt32LE(end) !== EOCD) end -= 1;
  if (end < floor) fail('no end of central directory record');
  const zip64 = end >= ZIP64_LOCATOR_SIZE && buffer.readUInt32LE(end - ZIP64_LOCATOR_SIZE) === ZIP64_LOCATOR;
  const count = buffer.readUInt16LE(end + 10);
  const offset = buffer.readUInt32LE(end + 16);
  if (zip64 || count === ZIP64_COUNT || offset === ZIP64_MARK) fail('Zip64 archives are not supported');
  return { count, offset };
}

// The war is checksummed, but the reader must not be a zip-slip primitive if the pin is ever bumped carelessly
function checkName(name) {
  const unsafe = name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\\') || name.split('/').includes('..');
  if (unsafe) fail(`unsafe entry name ${JSON.stringify(name)}`);
}

// ponytail: names are read as UTF-8 whatever flag bit 11 says; the war's names are ASCII, add CP437 if a pin ever carries another
function centralEntry(buffer, at) {
  if (buffer.readUInt32LE(at) !== CENTRAL) fail('bad central directory header');
  const flags = buffer.readUInt16LE(at + 8);
  const method = buffer.readUInt16LE(at + 10);
  const nameLength = buffer.readUInt16LE(at + 28);
  const name = buffer.toString('utf8', at + CENTRAL_SIZE, at + CENTRAL_SIZE + nameLength);
  checkName(name);
  if (flags & ENCRYPTED) fail(`${name} is encrypted`);
  if (method !== STORED && method !== DEFLATED) fail(`${name} uses unsupported method ${method}`);
  const header = { name, method, crc: buffer.readUInt32LE(at + 16), packed: buffer.readUInt32LE(at + 20), size: buffer.readUInt32LE(at + 24), local: buffer.readUInt32LE(at + 42) };
  if ([header.packed, header.size, header.local].includes(ZIP64_MARK)) fail(`${name} needs Zip64, which is not supported`);
  const next = at + CENTRAL_SIZE + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  return { header, next };
}

// The sizes come from the central directory: a local header written with a data descriptor holds zeros there
function inflate(buffer, { name, method, crc, packed, size, local }) {
  if (buffer.readUInt32LE(local) !== LOCAL) fail(`${name} has no local header`);
  const start = local + LOCAL_SIZE + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
  const raw = buffer.subarray(start, start + packed);
  // capped at the declared size: a lying header cannot inflate past it, even on a pin bumped carelessly
  const data = method === DEFLATED ? inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }) : raw;
  if (data.length !== size || crc32(data) !== crc) fail(`${name} fails its CRC-32`);
  return data;
}

/** The war's file entries, every name and method checked; bytes() inflates one on demand, so a pruned entry is never inflated. */
export function readZip(buffer) {
  const { count, offset } = directory(buffer);
  const entries = [];
  let at = offset;
  for (let index = 0; index < count; index += 1) {
    const { header, next } = centralEntry(buffer, at);
    at = next;
    if (!header.name.endsWith('/')) entries.push({ name: header.name, bytes: () => inflate(buffer, header) });
  }
  return entries;
}

/** The entries the prune keeps. */
export const prunedEntries = (entries) => entries.filter(({ name }) => !PRUNED.some((prefix) => name.startsWith(prefix)));

// Every output path is resolved and must stay inside the staging folder, whatever checkName let through
function writeEntry(staging, entry) {
  const file = resolve(staging, entry.name);
  const inside = relative(staging, file);
  if (inside === '' || isAbsolute(inside) || inside.split(sep)[0] === '..') fail(`${entry.name} leaves the staging folder`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, entry.bytes());
}

// Staged, then swapped in: a failed or interrupted run never leaves a half-unpacked webapp
function install(target, entries, stamp) {
  const staging = `${target}.tmp`;
  rmSync(staging, { recursive: true, force: true }); // a crashed run's leftovers
  try {
    mkdirSync(staging, { recursive: true });
    for (const entry of entries) writeEntry(staging, entry);
    writeFileSync(join(staging, STAMP), stamp);
    // a kill between these two leaves no stamp, so the next run installs again; a rename refused (a file held on Windows) cleans up below
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function readStamp(target) {
  try {
    return readFileSync(join(target, STAMP), 'utf8').trim();
  } catch {
    return undefined; // never installed, or a folder from before the stamp: install again
  }
}

// 50 MB fits in memory and needs no temp file to clean up; fetch follows GitHub's redirect to the asset host
async function downloadWar(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) }); // a stalled connection must not hang install or build
  if (!res.ok) throw new Error(`HTTP ${res.status}`); // the URL is already in the message this is wrapped in
  return Buffer.from(await res.arrayBuffer());
}

/** The folder every checkout of the machine shares the downloaded war in. */
export function drawioCacheDir(platform, env, home) {
  const path = platform === 'win32' ? win32 : posix;
  const absolute = (value) => (value && path.isAbsolute(value) ? value : undefined);
  const own = () => {
    if (platform === 'darwin') return path.join(home, 'Library', 'Caches');
    if (platform === 'win32') return absolute(env.LOCALAPPDATA) ?? path.join(home, 'AppData', 'Local');
    return path.join(home, '.cache');
  };
  return path.join(absolute(env.XDG_CACHE_HOME) ?? own(), 'agent-hive', 'drawio');
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const warnCache = (error) => console.warn(`draw.io: the download cache is not used (${error.message})`);

// a single line, since it is all the install's output says about it
function downloadError(url, error) {
  // Node's fetch says only "fetch failed": the reason is in its cause
  const reason = String(error?.cause?.message || error?.cause?.code || error?.message || error).replace(/\s*[\r\n]+\s*/g, ' ');
  return new Error(`draw.io: could not download ${url} (${reason}); set ${SKIP_ENV}=1 to install without it`, { cause: error });
}

async function downloadPinned(download, pin) {
  let war;
  try {
    war = await download(pin.url);
  } catch (error) {
    throw downloadError(pin.url, error);
  }
  const got = digest(war);
  if (got !== pin.sha256) fail(`SHA-256 ${got} does not match the pinned ${pin.sha256}`);
  return war;
}

// Any unreadable or altered entry is a miss: the lock and the store are what report a cache that does not work
function readCached(file, sha256) {
  try {
    const war = readFileSync(file);
    return digest(war) === sha256 ? war : undefined;
  } catch {
    return undefined;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH'; // EPERM: alive, another user's
  }
}

// ponytail: two waiters can both drop a stale lock, the second one dropping the first one's new lock: the worst is a double download,
// never a bad entry, since each stores by rename. An exclusive takeover would need a second lock
function dropStaleLock(lock) {
  let pid;
  let age;
  try {
    age = Date.now() - lstatSync(lock).mtimeMs; // the lock itself: a dangling symlink has an age too
    pid = Number(readFileSync(lock, 'utf8'));
  } catch {
    if (age === undefined) return; // released meanwhile
  }
  // no pid yet is a holder still writing it, so only its age makes it stale
  const dead = Number.isInteger(pid) && pid > 0 && !isAlive(pid);
  if (dead || age > LOCK_STALE_MS) rmSync(lock, { force: true });
}

// The war from the cache, or the lock that says this process is the one to download it
async function cachedOrLock(file, sha256) {
  const lock = `${file}.lock`;
  mkdirSync(dirname(file), { recursive: true });
  const deadline = Date.now() + LOCK_STALE_MS;
  let denials = 0;
  let told = false;
  for (;;) {
    const war = readCached(file, sha256);
    if (war) return { war };
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      const late = readCached(file, sha256); // stored between the read above and the lock
      if (late) unlock(lock);
      return late ? { war: late } : { lock };
    } catch (error) {
      // Windows answers EPERM or EBUSY for a file still being deleted; one that stays is a folder that cannot be written
      if (['EPERM', 'EBUSY'].includes(error.code)) denials += 1;
      else if (error.code !== 'EEXIST') throw error;
      if (denials >= LOCK_DENIALS) throw error;
    }
    // a lock dated ahead, or one holder after another failing: past this, a download of its own is the shorter wait
    if (Date.now() > deadline) throw new Error(`${lock} is still held`);
    dropStaleLock(lock);
    if (!told) console.log(`draw.io: waiting for another install's download (${lock})`); // minutes of silence would look hung
    told = true;
    await sleep(LOCK_POLL_MS);
  }
}

// only this process's own; one left behind is dropped by its dead pid
function unlock(lock) {
  try {
    if (readFileSync(lock, 'utf8') === String(process.pid)) rmSync(lock, { force: true });
  } catch {
    // never a reason to fail an install
  }
}

function store(file, war) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, war, { flag: 'wx' }); // never through a symlink planted in a shared cache folder
    renameSync(temp, file);
  } catch (error) {
    warnCache(error);
    try {
      rmSync(temp, { force: true });
    } catch {
      // the warning above already says the cache does not work
    }
  }
}

// The verified war: from the cache, else downloaded by one of the installs running and stored for the others
async function pinnedWar({ cache, env, pin, download }) {
  let file;
  let found;
  try {
    // homedir() throws for a user with no home (a container's arbitrary uid): that only costs the cache
    file = join(cache ?? drawioCacheDir(process.platform, env, homedir()), `${pin.version}-${pin.sha256}.war`);
    found = await cachedOrLock(file, pin.sha256);
  } catch (error) {
    warnCache(error);
    return downloadPinned(download, pin);
  }
  if (found.war) return found.war;
  try {
    const war = await downloadPinned(download, pin);
    store(file, war);
    return war;
  } finally {
    unlock(found.lock);
  }
}

/** vendor/drawio/ under root holds the pinned webapp, pruned: filled from the cache, or downloaded, when its stamp does not name the pin. */
export async function fetchDrawio({ root, env = process.env, download = downloadWar, pin = DRAWIO_PIN, cache }) {
  if (env[SKIP_ENV] === '1') return; // the test lanes: no network and no 50 MB per lane
  const target = join(root, 'vendor', 'drawio');
  const stamp = `${pin.version} ${pin.sha256}`;
  if (readStamp(target) === stamp) return;
  install(target, prunedEntries(readZip(await pinnedWar({ cache, env, pin, download }))), stamp);
}

/** What both entry points do with a failure: the message says what to do, a stack trace only buries it. */
export function reportFailure(error) {
  console.error(error.message);
  process.exitCode = 1;
}

if (import.meta.main) await fetchDrawio({ root: process.cwd() }).catch(reportFailure);
