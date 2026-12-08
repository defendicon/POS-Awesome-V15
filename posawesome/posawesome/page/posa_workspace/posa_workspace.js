(() => {
	const dist = "/assets/posawesome/dist/js/";

	function buildAsset(value, filename) {
		if (typeof value !== "string") throw new Error("Workspace build asset missing");
		const url = new URL(value, window.location.origin);
		const directory = url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
		if (url.origin !== window.location.origin || directory !== dist || !filename.test(url.pathname.split("/").pop())) {
			throw new Error("Invalid workspace build asset");
		}
		return url.href;
	}

	function addStylesheet(id, href) {
		if (document.getElementById(id)) return;
		const link = document.createElement("link");
		link.id = id;
		link.rel = "stylesheet";
		link.href = href;
		document.head.append(link);
	}

	async function loadWorkspace() {
		const response = await fetch(`${dist}version.json`, { cache: "no-store" });
		if (!response.ok) throw new Error("Workspace build manifest unavailable");
		const { assets } = await response.json();
		const bundle = buildAsset(assets?.workspace, /^workspace-[\w-]+\.js$/);
		const css = buildAsset(assets?.css, /^[\w-]+\.css$/);
		addStylesheet("posa-vuetify-css", "/assets/posawesome/node_modules/vuetify/dist/vuetify.min.css");
		addStylesheet("posa-posapp-css", css);
		return import(bundle);
	}

	frappe.pages["posa-workspace"].on_page_load = (wrapper) => {
		const page = frappe.ui.make_app_page({
			parent: wrapper,
			title: __("POS Awesome Workspace"),
			single_column: true,
		});
		const container = document.createElement("div");
		container.className = "posa-operations-root";
		page.main.get(0).append(container);

		let generation = 0;
		let app;
		const show = async () => {
			if (app) return;
			const request = ++generation;
			try {
				const { mountWorkspace } = await loadWorkspace();
				if (request === generation) app = mountWorkspace(container);
			} catch (error) {
				if (request !== generation) return;
				console.error("Unable to load POS Awesome Workspace", error);
				container.textContent = __("Unable to load Workspace. Reopen this page to retry.");
			}
		};
		$(wrapper).on("show.posaWorkspace", show);
		$(wrapper).on("hide.posaWorkspace", () => {
			generation += 1;
			app?.unmount();
			app = undefined;
		});
	};
})();
