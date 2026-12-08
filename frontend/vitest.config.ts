import { mergeConfig } from "vite";
import viteConfig from "./vite.config.js";

const testViteConfig = {
	...viteConfig,
	// The Frappe style extractor writes beside source files during transforms.
	// Keep the existing compiler configuration, but never write build CSS in tests.
	plugins: viteConfig.plugins.filter((plugin) => plugin.name !== "frappe-vue-style"),
};

export default mergeConfig(testViteConfig, {
	test: {
		// Shared VPS: one worker and one file at a time.
		maxWorkers: 1,
		minWorkers: 1,
		fileParallelism: false,
		include: [
			"tests/**/*.spec.{js,ts}",
			"tests/**/*.test.{js,ts}",
			"src/**/__tests__/**/*.{js,ts}",
		],
		exclude: ["tests/smoke/**", "tests/e2e/**", "tests/performance/TTI.spec.ts"],
	},
});
