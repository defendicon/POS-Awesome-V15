import { build as bundleCheckout } from "esbuild";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
export default defineConfig({
	root,
	base: "./",
	publicDir: false,
	plugins: [
		vue(),
		{
			name: "local-icon-fonts",
			enforce: "pre",
			transform(source, id) {
				// The offline protocol only serves exact manifest paths. Vite hashes these fonts.
				if (id.replaceAll("\\", "/").endsWith("/@mdi/font/css/materialdesignicons.css"))
					return source.replace(/(materialdesignicons-webfont\.\w+)\?[^)"']+/g, "$1");
			},
		},
		{
			name: "local-asset-list",
			async buildStart() {
				await bundleCheckout({
					absWorkingDir: root,
					entryPoints: ["socket.io-client"],
					bundle: true,
					platform: "node",
					format: "cjs",
					outfile: root + "../desktop-pilot/generated/socket.cjs",
				});
				await bundleCheckout({
					entryPoints: [root + "src/offline/terminal/checkout.ts"],
					bundle: true,
					platform: "neutral",
					format: "cjs",
					outfile: root + "../desktop-pilot/generated/checkout.cjs",
				});
			},
			generateBundle(_, bundle) {
				for (const chunk of Object.values(bundle)) {
					if (chunk.type !== "chunk") continue;
					for (const id of Object.keys(chunk.modules)) {
						if (
							/\/node_modules\/dexie\/|\/offline\/(db|storage\/(web|webQueries|browserRecovery))\.ts/.test(
								id.replaceAll("\\", "/"),
							)
						) {
							this.error("Browser storage imported into local POS: " + id);
						}
					}
				}
				const names = Object.keys(bundle);
				this.emitFile({ type: "asset", fileName: "assets.json", source: JSON.stringify(names) });
			},
			enforce: "post",
		},
	],
	build: {
		outDir: "../desktop-pilot/ui",
		emptyOutDir: true,
		rollupOptions: { input: root + "local.html" },
	},
});
