import {
	getSyncResourceDefinitions,
	getSyncResourcesForTrigger,
} from "./resourceRegistry";
import { setSyncResourceState } from "./syncState";
import type { SyncResourceState } from "./types";
import { SyncCoordinator as Core } from "./CoordinatorCore";

export class SyncCoordinator extends Core {
	protected async persist(state: SyncResourceState) {
		await setSyncResourceState(state);
	}
}

/**
 * Creates a {@link SyncCoordinator} pre-loaded with the full default resource registry.
 * This is the standard factory used by `useSyncCoordinator` at app startup.
 */
export function createDefaultSyncCoordinator() {
	return new SyncCoordinator({
		resources: getSyncResourcesForTrigger("boot").length
			? getSyncResourceDefinitions()
			: [],
	});
}
