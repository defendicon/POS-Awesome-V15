import { createCache } from "./offline/storage/cache";
import { desktopRuntime } from "./platform/desktopRuntime";
import { loadStartup } from "./platform/runtime";
import { createStorage } from "./offline/storage/ports";
import { nativeDriver } from "./offline/storage/native";

async function boot() {
	const host = desktopRuntime();
	const state = await loadStartup(host);
	const storage = createStorage(nativeDriver(host.storage));
	const snapshot: Record<string, unknown> = {};
	await createCache(storage).hydrate(snapshot, ["pilot.check"]);
	const saved = snapshot["pilot.check"];
	if (
		saved !== undefined &&
		(!Number.isSafeInteger(saved) ||
			Number(saved) < 1 ||
			Number(saved) > state.launches)
	)
		throw Error("Invalid saved check");
	const { mountLocal } = await import("./platform/mountLocal");
	mountLocal(state, storage, host.terminal, saved as number | undefined);
}

boot().catch((error) => {
	console.error("Local startup failed", error);
	document.getElementById("app")!.textContent =
		"Unable to open the local pilot. Close other copies and retry. If this persists, repair the installation without deleting terminal data.";
});
