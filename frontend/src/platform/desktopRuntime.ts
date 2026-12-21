import type { LocalHost } from "./runtime";
import type { Driver } from "../offline/storage/ports";
import type { TerminalHost } from "./terminalHost";
type DesktopHost = LocalHost & { storage: Driver; terminal: TerminalHost };

export function desktopRuntime(): DesktopHost {
	const host = (window as Window & { posPilot?: DesktopHost }).posPilot;
	if (!host || typeof host.startup !== "function")
		throw new Error("Missing desktop bridge");
	return host;
}
