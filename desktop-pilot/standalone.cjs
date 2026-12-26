const { DatabaseSync } = require("node:sqlite");
const { randomUUID, randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const derive = require("node:util").promisify(scrypt);

// Only the host can read credentials. Keep this database separate from the
// ERPNext cache, so refresh, handover and delivery cannot touch local records.
function localHost(file, safeStorage, picker, beforeCreate = async () => {}) {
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
	function syncLog(fn) {
		return database((db) => {
			db.exec(
				"CREATE TABLE IF NOT EXISTS standalone_sync_log(id INTEGER PRIMARY KEY, checked INTEGER NOT NULL, state TEXT NOT NULL, uploaded INTEGER NOT NULL, downloaded INTEGER NOT NULL) STRICT",
			);
			return fn(db);
		});
	}
	const key = (pin, salt) => derive(pin, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 67108864 });
	return {
		generate: randomUUID,
		syncHistory() {
			return syncLog((db) =>
				db
					.prepare(
						"SELECT checked,state,uploaded,downloaded FROM standalone_sync_log ORDER BY id DESC LIMIT 100",
					)
					.all(),
			);
		},
		logSync({ checked, state, uploaded, downloaded }) {
			syncLog((db) => {
				db.prepare(
					"INSERT INTO standalone_sync_log(checked,state,uploaded,downloaded) VALUES (?,?,?,?)",
				).run(checked, state, uploaded, downloaded);
				db.exec(
					"DELETE FROM standalone_sync_log WHERE id <= (SELECT MAX(id)-100 FROM standalone_sync_log)",
				);
			});
		},
		...(picker ? require("./portable.cjs").portable(picker) : {}),
		async restoreEmpty(workspace, book, check) {
			if (!(await safeStorage.isAsyncEncryptionAvailable()))
				throw Error("Protected storage unavailable");
			const encrypt = async (data) => {
				const text = JSON.stringify(data);
				const cipher = await safeStorage.encryptStringAsync(text);
				if ((await safeStorage.decryptStringAsync(cipher)).result !== text)
					throw Error("Verification failed");
				return cipher;
			};
			const config = await encrypt(workspace);
			const records = await encrypt(book);
			await beforeCreate(check);
			check();
			database((db) => {
				db.exec("BEGIN IMMEDIATE");
				try {
					db.exec(
						"CREATE TABLE IF NOT EXISTS local_book(company TEXT PRIMARY KEY, revision INTEGER NOT NULL, cipher BLOB NOT NULL) STRICT",
					);
					if (
						db.prepare("SELECT 1 FROM workspace").get() ||
						db.prepare("SELECT 1 FROM local_book").get()
					)
						throw Error("Standalone: Restore requires empty storage.");
					db.prepare("INSERT INTO workspace VALUES(1,?,?)").run(workspace.revision, config);
					db.prepare("INSERT INTO local_book VALUES(?,?,?)").run(
						book.company,
						book.revision,
						records,
					);
					db.exec("COMMIT");
				} catch (e) {
					db.exec("ROLLBACK");
					throw e;
				}
			});
		},
		backup(company, revision, bookRevision) {
			const path = file + "." + Date.now() + "-" + randomUUID() + ".backup";
			return database((db) => {
				const result = require("./cutover.cjs").checkpoint(db, path);
				const copy = new DatabaseSync(path, { readOnly: true });
				try {
					for (const [sql, expected, args] of [
						["SELECT revision,cipher FROM workspace WHERE singleton=1", revision, []],
						[
							"SELECT revision,cipher FROM local_book WHERE company=?",
							bookRevision,
							[company],
						],
					]) {
						const original = db.prepare(sql).get(...args);
						const saved = copy.prepare(sql).get(...args);
						if (!expected && !original && !saved) continue;
						if (
							original?.revision !== expected ||
							saved?.revision !== expected ||
							!Buffer.from(original.cipher).equals(saved.cipher)
						)
							throw Error(
								"Standalone: Backup verification failed. Preserve the original database.",
							);
					}
					return { ...result, path };
				} finally {
					copy.close();
				}
			});
		},
		async readBook(company) {
			const row = database((db) => {
				db.exec(
					"CREATE TABLE IF NOT EXISTS local_book(company TEXT PRIMARY KEY, revision INTEGER NOT NULL, cipher BLOB NOT NULL) STRICT",
				);
				return db.prepare("SELECT revision,cipher FROM local_book WHERE company=?").get(company);
			});
			if (!row) return { revision: 0, entries: [] };
			const book = JSON.parse(
				(await safeStorage.decryptStringAsync(Buffer.from(row.cipher))).result,
			);
			if (book.company !== company || book.revision !== row.revision) throw Error("Invalid book");
			return book;
		},
		async writeBook(book, check) {
			const cipher = await safeStorage.encryptStringAsync(JSON.stringify(book));
			check();
			const result = database((db) =>
				db
					.prepare(
						"INSERT INTO local_book VALUES(?,?,?) ON CONFLICT(company) DO UPDATE SET revision=excluded.revision,cipher=excluded.cipher WHERE local_book.revision=excluded.revision-1",
					)
					.run(book.company, book.revision, cipher),
			);
			if (result.changes !== 1) throw Error("Standalone: Reload records and retry.");
		},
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
		async save(expected, value, check = () => {}) {
			if (!(await safeStorage.isAsyncEncryptionAvailable()))
				throw Error("Protected storage unavailable");
			const revision = expected + 1;
			const cipher = await safeStorage.encryptStringAsync(
				JSON.stringify({ tag: "standalone-v1", revision, value }),
			);
			if (expected === 0) await beforeCreate(check);
			check();
			const result = database((db) =>
				expected === 0
					? db.prepare("INSERT INTO workspace VALUES(1,?,?)").run(revision, cipher)
					: db
							.prepare(
								"UPDATE workspace SET revision=?, cipher=? WHERE singleton=1 AND revision=?",
							)
							.run(revision, cipher, expected),
			);
			if (result.changes !== 1) throw Error("Standalone: Workspace changed. Restart the app.");
		},
	};
}
module.exports = { localHost };
