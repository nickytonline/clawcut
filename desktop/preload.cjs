const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("desktop", {
  invoke: (action, data) => ipcRenderer.invoke("editor", action, data),
  listen: (callback) => {
    const listener = (_, event) => callback(event);
    ipcRenderer.on("command", listener);
    return () => ipcRenderer.off("command", listener);
  },
});
