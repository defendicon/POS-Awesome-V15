import { createApp, h, type App } from "vue";
import { VApp, VMain } from "vuetify/components";
import WorkspaceHome from "./posapp/components/workspace/WorkspaceHome.vue";
import { createPosVuetify } from "./posapp/plugins/vuetify";

export function mountWorkspace(container: HTMLElement): App {
	const app = createApp({
		render: () =>
			h(VApp, null, {
				default: () =>
					h(VMain, null, { default: () => h(WorkspaceHome) }),
			}),
	});
	app.use(createPosVuetify());
	app.mount(container);
	return app;
}
