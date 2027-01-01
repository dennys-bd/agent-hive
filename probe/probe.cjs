// Throwaway probe for #977: koffi's win32-x64 binary alone, on the main thread and in a worker, under Node and Electron
const { Worker, isMainThread } = require('node:worker_threads');
const { freemem, totalmem } = require('node:os');
const t0 = performance.now();
const k = require('@koromix/koffi-win32-x64');
const lib = k.load('kernel32.dll');
const create = lib.func('void * __stdcall CreateMemoryResourceNotification(int type)');
const query = lib.func('int __stdcall QueryMemoryResourceNotification(void *handle, _Out_ int *state)');
const close = lib.func('int __stdcall CloseHandle(void *handle)');
const Info = k.struct({ cb: 'uint32_t', reserved: 'uint32_t', total: 'size_t', inUse: 'size_t', peak: 'size_t' });
const Each = k.proto('int __stdcall EachPageFile(void *context, void *info, const char16_t *name)');
const enumerate = lib.func('int __stdcall K32EnumPageFilesW(EachPageFile *each, void *context)');
const loadMs = performance.now() - t0;
const flag = (type) => { const h = create(type); const s = [-1]; const ok = query(h, s); const closed = close(h); return { null: h === null, ok, state: s[0], closed }; };
const pages = () => { const files = []; const ok = enumerate((_c, p, name) => { files.push({ name, ...k.decode(p, Info) }); return 1; }, null); return { ok, files }; };
const time = (f, n = 200) => { const t = performance.now(); for (let i = 0; i < n; i++) f(); return ((performance.now() - t) / n).toFixed(4); };
console.log(JSON.stringify({ node: process.version, electron: process.versions.electron, main: isMainThread, koffi: k.version, loadMs, structSize: k.sizeof(Info), low: flag(0), high: flag(1), pages: pages(), freeMB: freemem() >> 20, totalMB: Math.round(totalmem() / 2 ** 20), flagMs: time(() => flag(1)), pagesMs: time(pages) }, null, 1));
if (isMainThread) new Worker(__filename).on('error', (e) => { console.error(e); process.exitCode = 1; }).on('exit', (c) => console.log('worker exit', c));
