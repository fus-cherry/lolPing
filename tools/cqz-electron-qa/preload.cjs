const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('qa', {
  state: () => ipcRenderer.invoke('cqz-qa-state'),
  command: (action,args) => ipcRenderer.invoke('cqz-qa-action',action,args),
  onState: (cb) => {
    const l = (_,v) => cb(v);
    ipcRenderer.on('cqz-qa-state',l);
    return () => ipcRenderer.removeListener('cqz-qa-state',l);
  },
});
