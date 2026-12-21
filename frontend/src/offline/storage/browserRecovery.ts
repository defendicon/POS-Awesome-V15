// Cart saves and invoice intents must complete synchronously before navigation.
// Only the web host uses these ports. Native checkout needs an atomic sale command.
export interface RecoveryStorage {
	readonly device: Storage;
	readonly tab: Storage;
}
export const browserRecovery: RecoveryStorage = {
	get device() {
		return localStorage;
	},
	get tab() {
		return sessionStorage;
	},
};
export function hasDeviceStorage() {
	return typeof localStorage !== "undefined";
}
