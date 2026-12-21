import { createApp, type Component } from "vue";

// Both hosts configure their own plugins before mounting the shared Vue application.
export function createPosApp(root: Component, props?: Record<string, unknown>) {
	return createApp(root, props);
}
