const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('authAPI', {
    init: () => ipcRenderer.invoke('auth-init'),
    submit: (user, pass, remember) => ipcRenderer.send('auth-submit', user, pass, remember),
    cancel: () => ipcRenderer.send('auth-cancel')
});
