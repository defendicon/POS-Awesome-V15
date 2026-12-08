export type WorkspaceShortcut = "alt-k" | "alt-shift-k" | "off";

export interface WorkspacePreferences {
	favorites: string[];
	recent: string[];
	shortcut: WorkspaceShortcut;
}

export function workspacePreferenceKey(user: string | undefined, company: string | null) {
	if (!user || user === "Guest" || !company) return "";
	return `posa_workspace_preferences:${encodeURIComponent(user)}:${encodeURIComponent(company)}`;
}

function safeKeys(value: unknown): string[] {
	return Array.isArray(value)
		? [...new Set(value.filter((item): item is string => typeof item === "string" && /^[a-z-]{1,30}$/.test(item)))].slice(0, 8)
		: [];
}

export function readWorkspacePreferences(key: string): WorkspacePreferences {
	const defaults: WorkspacePreferences = { favorites: [], recent: [], shortcut: "alt-k" };
	if (!key) return defaults;
	try {
		const stored = JSON.parse(localStorage.getItem(key) || "null");
		if (!stored) return defaults;
		return {
			favorites: safeKeys(stored.favorites),
			recent: safeKeys(stored.recent),
			shortcut: stored.shortcut === "off" || stored.shortcut === "alt-shift-k" ? stored.shortcut : "alt-k",
		};
	} catch {
		return defaults;
	}
}

export function writeWorkspacePreferences(key: string, value: WorkspacePreferences) {
	if (!key) return;
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Navigation remains available when local storage is unavailable.
	}
}

export interface RecoveryFilters {
	queue: string;
	priority: string | null;
	status: string | null;
	dueFrom: string;
	dueTo: string;
}

export function readRecoveryFilters(key: string): RecoveryFilters | null {
	if (!key) return null;
	try {
		const value = JSON.parse(localStorage.getItem(`${key}:recovery-filters`) || "null");
		if (!value || typeof value.queue !== "string") return null;
		const date = (input: unknown) => typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input) ? input : "";
		return {
			queue: value.queue,
			priority: typeof value.priority === "string" ? value.priority : null,
			status: typeof value.status === "string" ? value.status : null,
			dueFrom: date(value.dueFrom),
			dueTo: date(value.dueTo),
		};
	} catch {
		return null;
	}
}

export function writeRecoveryFilters(key: string, filters: RecoveryFilters) {
	if (!key) return;
	try {
		const { queue, priority, status, dueFrom, dueTo } = filters;
		localStorage.setItem(`${key}:recovery-filters`, JSON.stringify({ queue, priority, status, dueFrom, dueTo }));
	} catch {
		// Filter persistence is optional when storage is unavailable.
	}
}
