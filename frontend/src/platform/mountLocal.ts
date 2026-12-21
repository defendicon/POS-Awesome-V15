import "vuetify/styles";
import "@fontsource/roboto/400.css";
import "@fontsource/roboto/700.css";
import { createPinia } from "pinia";
import { createPosApp } from "../posapp/mountPos";
import vuetify from "../posapp/plugins/vuetify";
import LocalPilot from "./LocalPilot.vue";
import type { Startup } from "./runtime";
import type { StoragePort } from "../offline/storage/ports";
import type { TerminalHost } from "./terminalHost";

export function mountLocal(
	state: Startup,
	storage: StoragePort,
	terminal: TerminalHost,
	previous?: number,
) {
	const app = createPosApp(LocalPilot, { state, storage, terminal, previous });
	app.use(createPinia());
	app.use(vuetify);
	app.config.errorHandler = (error) => {
		console.error("Local view failed", error);
		document.getElementById("app")!.textContent =
			"Preview unavailable. Repair the pilot installation and reopen.";
	};
	app.mount("#app");
}
