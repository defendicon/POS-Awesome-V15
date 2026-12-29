// Scheduled backup policy (pure, host-independent).
//
// The schedule lives in settings: backupSchedule ("off" | "daily" |
// "weekly"), backupKeep (how many auto-backups to retain in the chosen
// folder), backupFolder (a user-chosen folder — point it at a
// OneDrive/Google Drive synced folder for a cloud copy) and
// backupLastAt / backupLastFile / backupLastKind recording the last
// successful run. The host writes the file; this module only decides
// whether a backup is due.

export const backupSchedules = ["off", "daily", "weekly"];

export function backupDue(settings, nowMs) {
	const schedule = settings?.backupSchedule;
	if (!["daily", "weekly"].includes(schedule)) return false;
	if (!settings?.backupFolder) return false;
	const last = Date.parse(settings.backupLastAt || "");
	if (!Number.isFinite(last)) return true;
	const interval = schedule === "daily" ? 86400000 : 7 * 86400000;
	return nowMs - last >= interval;
}

export function backupStatus(settings, nowMs, passwordSet = false) {
	return {
		schedule: settings?.backupSchedule || "off",
		keep: settings?.backupKeep ?? 7,
		folder: settings?.backupFolder || "",
		lastAt: settings?.backupLastAt || "",
		lastFile: settings?.backupLastFile || "",
		lastKind: settings?.backupLastKind || "",
		passwordSet: passwordSet === true,
		due: backupDue(settings, nowMs),
	};
}
