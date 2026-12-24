const { DatabaseSync } = require("node:sqlite");
const { existsSync, renameSync, statSync, writeFileSync } = require("node:fs");
function verify(db) {
	if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
		throw Error("SQLite integrity check failed");
	for (const table of [
		"terminal",
		"pages",
		"catalog_rows",
		"catalog_secret",
		"sync_history",
		"customer_requests",
		"offline_balances",
		"sales",
		"register_state",
		"delivery",
		"carts",
		"handover",
	]) {
		if (
			db
				.prepare(
					"SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
				)
				.get(table)
		)
			db.prepare("SELECT count(*) FROM " + table).get();
	}
}
function checkpoint(db, destination) {
	verify(db);
	const temp = destination + ".tmp";
	if (existsSync(temp))
		throw Error("Interrupted backup. Preserve the files for recovery.");
	db.prepare("VACUUM INTO ?").run(temp);
	const copy = new DatabaseSync(temp, { readOnly: true });
	try {
		verify(copy);
		for (const table of [
			"sales",
			"carts",
			"pages",
			"catalog_rows",
			"catalog_secret",
			"sync_history",
		"customer_requests",
		"offline_balances",
			"delivery",
			"handover",
			"terminal",
		]) {
			if (
				!db
					.prepare("SELECT 1 FROM sqlite_master WHERE name=?")
					.get(table)
			)
				continue;
			const sql = "SELECT count(*) AS n FROM " + table;
			if (copy.prepare(sql).get().n !== db.prepare(sql).get().n)
				throw Error("Incomplete backup");
		}
	} finally {
		copy.close();
	}
	renameSync(temp, destination);
	return { bytes: statSync(destination).size, created: Date.now() };
}
function protect(file) {
	const previous = [
		".installed",
		".backup",
		".backup.tmp",
		".v5", ".v5.tmp",
		".v4", ".v4.tmp",
		".v3",
		".v3.tmp",
		".v2",
		".v2.tmp",
		".v1",
		".v1.tmp",
		"-wal",
	].some((s) => existsSync(file + s));
	if (!existsSync(file) || !statSync(file).size) {
		if (previous)
			throw Error("Missing terminal database. Recovery required.");
		return;
	}
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		const v = db.prepare("PRAGMA user_version").get().user_version;
		if (v !== 1 && v !== 2 && v !== 3 && v !== 4 && v !== 5 && v !== 6)
			throw Error("Unsupported database version");
		verify(db);
		const expected =
			v === 1
				? ["terminal", "pages"]
				: [
						"terminal",
						"pages",
						"sales",
						"register_state",
						"delivery",
						"carts",
						"handover",
					];
		if(v>=6)expected.push("offline_balances");
		if (v >= 5) expected.push("customer_requests");
		if (v >= 4) expected.push("sync_history");
		if (v >= 3) expected.push("catalog_rows", "catalog_secret");
		for (const table of expected)
			if (
				!db
					.prepare("SELECT 1 FROM sqlite_master WHERE name=?")
					.get(table)
			)
				throw Error("Missing data table");
		if (v < 6 && !existsSync(file + ".v" + v))
			checkpoint(db, file + ".v" + v);
	} finally {
		db.close();
	}
}
function install(file, open) {
	protect(file);
	const result = open(file);
	writeFileSync(file + ".installed", "6");
	return result;
}
module.exports = { checkpoint, install };
