import { contextBridge, ipcRenderer } from 'electron';
import type { TextApi } from '../shared/ipc';

const api: TextApi = {
  // Inlined: a sandboxed preload can require electron, but not a generated sibling chunk.
  submit: (text, recipients) => ipcRenderer.invoke('text:submit', text, recipients),
  cancel: () => ipcRenderer.send('text:cancel'),
  draft: (text) => ipcRenderer.send('text:draft', text),
  switchRoom: (shortcut, draft) => ipcRenderer.send('text:switchRoom', shortcut, draft),
  strings: () => ipcRenderer.invoke('text:strings'),
};

contextBridge.exposeInMainWorld('textApi', api);
