const fs = require("node:fs/promises");
const { join } = require("node:path");

// Scheduled ("auto") backups in a user-chosen folder. Point the folder
// at a OneDrive / Google Drive synced folder and each backup becomes a
// cloud copy without any cloud account code in the app.
//
// File names are POS-auto-YYYY-MM-DD-HHmmssSSS-<uuid>.posabackup (portable,
// restorable on another PC with the backup password) or .backup
// (encrypted SQLite copy, only readable with this Windows profile's
// protected key). Retention only ever deletes files matching that exact
// pattern in that folder, newest `keep` files survive.

const autoPattern =
	/^POS-auto-\d{4}-\d\d-\d\d-\d{9}-[0-9a-f-]{36}\.(posabackup|backup)$/i;

function autoName(date, uuid, extension) {
	const pad = (n) => String(n).padStart(2, "0");
	const stamp =
		date.getFullYear() +
		"-" +
		pad(date.getMonth() + 1) +
		"-" +
		pad(date.getDate()) +
		"-" +
		pad(date.getHours()) +
		pad(date.getMinutes()) +
		pad(date.getSeconds()) +
		String(date.getMilliseconds()).padStart(3, "0");
	return "POS-auto-" + stamp + "-" + uuid + "." + extension;
}

// Pure retention decision: given file names in the folder, which auto
// backups to delete so the newest `keep` remain. Names sort by their
// embedded timestamp, so no stat calls are needed.
function retention(names, keep) {
	const autos = names.filter((name) => autoPattern.test(name)).sort();
	return autos.slice(0, Math.max(0, autos.length - Math.max(1, keep)));
}

async function pruneAutoBackups(dir, keep) {
	let names;
	try {
		names = await fs.readdir(dir);
	} catch {
		return 0;
	}
	let removed = 0;
	for (const name of retention(names, keep)) {
		try {
			await fs.unlink(join(dir, name));
			removed++;
		} catch {
			// A locked/vanished old backup must not fail the new one.
		}
	}
	return removed;
}

module.exports = { autoName, autoPattern, retention, pruneAutoBackups };
