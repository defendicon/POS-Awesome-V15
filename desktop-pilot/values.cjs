const { DatabaseSync } = require("node:sqlite");
const { validateCommand, validateResponse } = process.versions.electron
	? require("./wire.mjs")
	: require("../frontend/src/offline/storage/wire.mjs");
function execute(file, scope, command) {
	if (typeof scope !== "string" || !scope.trim())
		throw Error("Missing storage scope");
	validateCommand(command);
	const db = new DatabaseSync(file, { readOnly: command.op === "read" });
	try {
		db.exec(
			"PRAGMA busy_timeout=1500; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON",
		);
		if (db.prepare("PRAGMA user_version").get().user_version !== 2)
			throw Error("Storage unavailable");
		db.exec(command.op === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
		try {
			let result;
			if (command.op === "read") {
				const read = db.prepare(
					"SELECT payload FROM storage_values WHERE scope=? AND key=?",
				);
				const rows = [];
				let size = 0;
				for (const key of command.keys) {
					const hit = read.get(scope, key);
					if (!hit) continue;
					size += hit.payload.length;
					if (size > 1024 * 1024)
						throw Error("Storage response too large");
					rows.push({ key, value: JSON.parse(hit.payload) });
				}
				result = { v: 1, rows };
			} else {
				const remove = db.prepare(
					"DELETE FROM storage_values WHERE scope=? AND key=?",
				);
				const put = db.prepare(
					"INSERT INTO storage_values(scope,key,payload) VALUES(?,?,?) ON CONFLICT(scope,key) DO UPDATE SET payload=excluded.payload",
				);
				for (const key of command.remove) remove.run(scope, key);
				for (const row of command.put)
					put.run(scope, row.key, JSON.stringify(row.value));
				result = { v: 1, committed: true };
			}
			validateResponse(command, result);
			db.exec("COMMIT");
			return result;
		} catch (error) {
			if (db.isTransaction) db.exec("ROLLBACK");
			throw error;
		}
	} finally {
		db.close();
	}
}
module.exports = { execute };
