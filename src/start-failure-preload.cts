// The bridge of the start failure window (#1321): these calls and nothing else of Electron. CommonJS, as window-preload.cts: a sandboxed
// preload is loaded as a script.
import { contextBridge, ipcRenderer } from 'electron';

const bridge: StartFailureBridge = {
  view: () => ipcRenderer.invoke('startFailure:view'),
  retry: () => ipcRenderer.invoke('startFailure:retry'),
  openLog: () => ipcRenderer.invoke('startFailure:openLog'),
  openConfig: () => ipcRenderer.invoke('startFailure:openConfig'),
  close: () => ipcRenderer.invoke('startFailure:close'),
  onChange: (callback) => {
    const listener = (_event: unknown, view: Parameters<typeof callback>[0]): void => callback(view);
    ipcRenderer.on('startFailure:changed', listener);
    return () => { ipcRenderer.removeListener('startFailure:changed', listener); };
  },
};

contextBridge.exposeInMainWorld('startFailure', bridge);
