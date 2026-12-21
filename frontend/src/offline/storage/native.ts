import type { Driver } from "./ports";

// Hosts expose one operation at a time. Scope, file names and SQL stay outside Vue.
export function nativeDriver(invoke: Driver): Driver {
	if (typeof invoke !== "function")
		throw new Error("Native storage unavailable");
	return (command) => invoke(command);
}
