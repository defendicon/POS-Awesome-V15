const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("posPilot", {
	startup: () => ipcRenderer.invoke("pilot:startup"),
	storage: (command) => ipcRenderer.invoke("pilot:storage", command),
	terminal: {
		request: (action, data) =>
			ipcRenderer.invoke("terminal:request", action, data),
		onProgress: (handler) => {
			const listener = (_event, message) => handler(message);
			ipcRenderer.on("terminal:progress", listener);
			return () =>
				ipcRenderer.removeListener("terminal:progress", listener);
		},
	},
});
