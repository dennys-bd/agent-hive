// The Windows reads Node has no call for (#977): kernel32's high-memory notification and its page files, through koffi's prebuilt binary.
// The only file that knows koffi. A wrong signature here would end the whole daemon, which no try can catch: keep to these four functions.
import { createRequire } from 'node:module';
import type { Usage } from './types.js';

// Installed on Windows x64 alone, so an import would fail tsc everywhere else: it is required on the first read, and typed below
const PACKAGE = '@koromix/koffi-win32-x64';
const HIGH_MEMORY = 1; // HighMemoryResourceNotification
const PAGE_BYTES = 4096; // a page of x64 Windows
const GO_ON = 1; // what the callback returns for the next page file

interface PageFileInfo { total: number; inUse: number } // in pages
type EachPageFile = (context: unknown, info: unknown, name: string) => number;

interface Kernel32 {
  create(type: number): unknown; // a handle, null on a failure
  query(handle: unknown, state: number[]): number;
  close(handle: unknown): number;
  enumerate(each: EachPageFile, context: null): number;
  infoOf(pointer: unknown): PageFileInfo;
}

/** The part of koffi used here: the binary package carries no types. */
interface Koffi {
  load(path: string): { func<F>(definition: string): F };
  struct(fields: Record<string, string>): object;
  proto(definition: string): object;
  decode(pointer: unknown, type: object): PageFileInfo;
}

function bind(): Kernel32 {
  const koffi = createRequire(import.meta.url)(PACKAGE) as Koffi;
  const kernel32 = koffi.load('kernel32.dll');
  // ENUM_PAGE_FILE_INFORMATION
  const info = koffi.struct({ cb: 'uint32_t', reserved: 'uint32_t', total: 'size_t', inUse: 'size_t', peak: 'size_t' });
  koffi.proto('int __stdcall EachPageFile(void *context, void *info, const char16_t *name)'); // the name K32EnumPageFilesW's line uses
  return {
    create: kernel32.func<Kernel32['create']>('void * __stdcall CreateMemoryResourceNotification(int type)'),
    query: kernel32.func<Kernel32['query']>('int __stdcall QueryMemoryResourceNotification(void *handle, _Out_ int *state)'),
    close: kernel32.func<Kernel32['close']>('int __stdcall CloseHandle(void *handle)'),
    enumerate: kernel32.func<Kernel32['enumerate']>('int __stdcall K32EnumPageFilesW(EachPageFile *each, void *context)'),
    infoOf: (pointer) => koffi.decode(pointer, info),
  };
}

let bound: Kernel32 | undefined; // once per thread; a load that failed is tried, and throws, again
const kernel = (): Kernel32 => {
  bound ??= bind();
  return bound;
};

/** Whether Windows says memory is plentiful. A call that fails throws: its state would stay 0, which reads as high pressure. */
export function highMemory(): boolean {
  const { create, query, close } = kernel();
  const handle = create(HIGH_MEMORY);
  if (handle === null) throw new Error('CreateMemoryResourceNotification failed');
  // closed in each read: the sampler replaces a stuck thread, and a handle it kept would stay open in the daemon
  try {
    const state = [0];
    if (query(handle, state) === 0) throw new Error('QueryMemoryResourceNotification failed');
    return state[0] !== 0;
  } finally {
    close(handle);
  }
}

/** Every page file, in bytes. None configured is an empty list. */
export function pageFiles(): Usage[] {
  const { enumerate, infoOf } = kernel();
  const files: Usage[] = [];
  const listed = enumerate((_context, pointer) => {
    const { total, inUse } = infoOf(pointer); // copied here: the pointer is dead once the callback returns
    files.push({ used: inUse * PAGE_BYTES, total: total * PAGE_BYTES });
    return GO_ON;
  }, null);
  if (listed === 0) throw new Error('K32EnumPageFilesW failed');
  return files;
}
