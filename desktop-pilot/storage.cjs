const { DatabaseSync, backup } = require("node:sqlite");
const { existsSync, readFileSync, renameSync } = require("node:fs");
const { isPreview } = process.versions.electron
	? require("./preview.mjs")
	: require("../frontend/src/platform/preview.mjs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");

function check(db) {
	if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok")
		throw Error("Integrity check failed");
}

function readState(db) {
	const row = db
		.prepare(
			"SELECT launches, CASE WHEN length(CAST(preview AS BLOB))>4096 THEN '' ELSE preview END AS preview FROM pilot WHERE singleton=1",
		)
		.get();
	const preview = JSON.parse(row.preview);
	if (
		!Number.isSafeInteger(row.launches) ||
		row.launches < 0 ||
		(preview !== null && !isPreview(preview))
	)
		throw Error("Invalid pilot data");
	return { v: 1, launches: row.launches, preview };
}

async function startup(file) {
	const hasBackup =
		existsSync(file + ".backup") || existsSync(file + ".backup.tmp");
	if (hasBackup && !existsSync(file))
		throw Error("Database recovery required");
	const db = new DatabaseSync(file);
	try {
		db.exec(
			"PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL",
		);
		check(db);
		const version = db.prepare("PRAGMA user_version").get().user_version;
		if (!version && hasBackup) throw Error("Database recovery required");
		const migrations = ["001.sql", "002.sql"].map((name, index) => {
			const sql = readFileSync(join(__dirname, "schema", name), "utf8");
			const checksum = createHash("sha256")
				.update(sql.replaceAll("\r\n", "\n"))
				.digest("hex");
			return { number: index + 1, sql, checksum };
		});
		if (version > migrations.length)
			throw Error("Database needs a newer application");
		for (const step of migrations.slice(0, version)) {
			if (
				db
					.prepare("SELECT checksum FROM migrations WHERE version=?")
					.get(step.number)?.checksum !== step.checksum
			)
				throw Error("Database schema mismatch");
		}
		if (
			db.prepare("PRAGMA journal_mode=WAL").get().journal_mode !==
				"wal" ||
			db.prepare("PRAGMA synchronous").get().synchronous !== 2 ||
			db.prepare("PRAGMA foreign_keys").get().foreign_keys !== 1
		)
			throw Error("Unsafe database settings");
		// This small diagnostic DB is backed up before each subsequent launch.
		if (version) {
			readState(db);
			const stage = file + ".backup.tmp";
			await backup(db, stage);
			const copy = new DatabaseSync(stage, { readOnly: true });
			try {
				check(copy);
				readState(copy);
			} finally {
				copy.close();
			}
			renameSync(stage, file + ".backup");
		}
		db.exec("BEGIN IMMEDIATE");
		try {
			if (!version) {
				db.exec(
					"CREATE TABLE migrations(version INTEGER PRIMARY KEY, checksum TEXT NOT NULL)",
				);
			}
			for (const step of migrations.slice(version)) {
				db.exec(step.sql);
				db.prepare("INSERT INTO migrations VALUES(?,?)").run(
					step.number,
					step.checksum,
				);
			}
			db.exec("UPDATE pilot SET launches=launches+1 WHERE singleton=1");
			const result = readState(db);
			db.exec("COMMIT");
			return result;
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	} finally {
		db.close();
	}
}

module.exports = { startup };
