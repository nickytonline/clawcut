const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("desktop", {
  invoke: (action, data) => ipcRenderer.invoke("editor", action, data),
  onEditorCall: (callback) => {
    const listener = (_, message) => callback(message);
    ipcRenderer.on("editor-call", listener);
    return () => ipcRenderer.off("editor-call", listener);
  },
  onMediaJob: (callback) => {
    const listener = (_, job) => callback(job);
    ipcRenderer.on("media-job", listener);
    return () => ipcRenderer.off("media-job", listener);
  },
  listen: (callback) => {
    const listener = (_, event) => callback(event);
    ipcRenderer.on("command", listener);
    return () => ipcRenderer.off("command", listener);
  },
});
