const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("posPilot", {
	startup: () => ipcRenderer.invoke("pilot:startup"),
	storage: (command) => ipcRenderer.invoke("pilot:storage", command),
	terminal: {
		standalone: (data) => ipcRenderer.invoke("terminal:standalone", data),
		request: (action, data) =>
			ipcRenderer.invoke("terminal:request", action, data),
		syncStatus: () => ipcRenderer.invoke("terminal:syncStatus"),
		appInfo: () => ipcRenderer.invoke("terminal:appInfo"),
		openDataFolder: () => ipcRenderer.invoke("terminal:openDataFolder"),
		onSyncChanged: (handler) => {
			const listener = () => handler();
			ipcRenderer.on("terminal:syncChanged", listener);
			return () =>
				ipcRenderer.removeListener("terminal:syncChanged", listener);
		},
		onCatalogChange: (handler) => {
			const listener = () => handler();
			ipcRenderer.on("terminal:catalog", listener);
			return () =>
				ipcRenderer.removeListener("terminal:catalog", listener);
		},
		onProgress: (handler) => {
			const listener = (_event, message) => handler(message);
			ipcRenderer.on("terminal:progress", listener);
			return () =>
				ipcRenderer.removeListener("terminal:progress", listener);
		},
	},
});
