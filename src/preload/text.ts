import { contextBridge, ipcRenderer } from 'electron';
import type { TextApi } from '../shared/ipc';

const api: TextApi = {
  // Inlined: a sandboxed preload can require electron, but not a generated sibling chunk.
  submit: (text, recipients) => ipcRenderer.invoke('text:submit', text, recipients),
  cancel: () => ipcRenderer.send('text:cancel'),
  strings: () => ipcRenderer.invoke('text:strings'),
};

contextBridge.exposeInMainWorld('textApi', api);
