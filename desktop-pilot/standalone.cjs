const { DatabaseSync } = require("node:sqlite");
const { randomUUID, randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const derive = require("node:util").promisify(scrypt);

// Only the host can read credentials. Keep this database separate from the
// ERPNext cache, so refresh, handover and delivery cannot touch local records.
function localHost(file, safeStorage) {
	function database(fn) {
		const db = new DatabaseSync(file);
		try {
			db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=1500");
			db.exec(
				"CREATE TABLE IF NOT EXISTS workspace(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, cipher BLOB NOT NULL) STRICT",
			);
			return fn(db);
		} finally {
			db.close();
		}
	}
	const key = (pin, salt) => derive(pin, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 67108864 });
	return {
		generate: randomUUID,
		async createPin(pin) {
			const salt = randomBytes(24).toString("hex");
			return { salt, hash: (await key(pin, salt)).toString("hex") };
		},
		async verifyPin(pin, record) {
			return timingSafeEqual(Buffer.from(record.hash, "hex"), await key(pin, record.salt));
		},
		async load() {
			const row = database((db) =>
				db.prepare("SELECT revision,cipher FROM workspace WHERE singleton=1").get(),
			);
			if (!row) return null;
			const plain = await safeStorage.decryptStringAsync(Buffer.from(row.cipher));
			const payload = JSON.parse(plain.result);
			if (payload.tag !== "standalone-v1" || payload.revision !== row.revision)
				throw Error("Invalid standalone storage");
			return payload;
		},
		async save(expected, value) {
			if (!(await safeStorage.isAsyncEncryptionAvailable()))
				throw Error("Protected storage unavailable");
			const revision = expected + 1;
			const cipher = await safeStorage.encryptStringAsync(
				JSON.stringify({ tag: "standalone-v1", revision, value }),
			);
			const result = database((db) =>
				expected === 0
					? db.prepare("INSERT INTO workspace VALUES(1,?,?)").run(revision, cipher)
					: db
							.prepare(
								"UPDATE workspace SET revision=?, cipher=? WHERE singleton=1 AND revision=?",
							)
							.run(revision, cipher, expected),
			);
			if (result.changes !== 1)
				throw Error("Standalone: Workspace changed. Restart the app.");
		},
	};
}
module.exports = { localHost };
