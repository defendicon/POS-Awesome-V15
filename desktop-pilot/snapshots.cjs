const { DatabaseSync } = require("node:sqlite");
function snapshots(file, checkpoint = () => {}) {
	const db = new DatabaseSync(file);
	db.exec(
		"PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL",
	);
	const version = db.prepare("PRAGMA user_version").get().user_version;
	if (version > 2) throw Error("Newer snapshot database");
	if (!version)
		db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE pages(generation TEXT,resource TEXT,page INTEGER,cipher BLOB NOT NULL, PRIMARY KEY(generation,resource,page)) STRICT, WITHOUT ROWID;
 CREATE TABLE terminal(singleton INTEGER PRIMARY KEY CHECK(singleton=1),generation TEXT,manifest BLOB,guard BLOB) STRICT;
 INSERT INTO terminal(singleton) VALUES(1);
 PRAGMA user_version=1; COMMIT;`);
	db.exec(
		"BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS register_state(singleton INTEGER PRIMARY KEY, revision INTEGER NOT NULL) STRICT; INSERT OR IGNORE INTO register_state VALUES(1,0); CREATE TABLE IF NOT EXISTS carts(scope TEXT PRIMARY KEY, cipher BLOB NOT NULL) STRICT; CREATE TABLE IF NOT EXISTS sales(id TEXT PRIMARY KEY, scope TEXT NOT NULL, warehouse TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, cipher BLOB NOT NULL) STRICT; CREATE INDEX IF NOT EXISTS sales_warehouse ON sales(warehouse); COMMIT;",
	);
	db.exec(
		"CREATE TABLE IF NOT EXISTS delivery(id TEXT PRIMARY KEY, lease TEXT NOT NULL, expires INTEGER NOT NULL, complete INTEGER NOT NULL) STRICT",
	);
	if (version < 2)
		db.exec(
			"BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS handover(singleton INTEGER PRIMARY KEY CHECK(singleton=1),cipher BLOB NOT NULL) STRICT; PRAGMA user_version=2; COMMIT;",
		);
	const versionOfSales = () =>
		db
			.prepare("SELECT revision FROM register_state WHERE singleton=1")
			.get().revision;
	let staging = null;
	function assert(value) {
		if (!value) throw Error("Invalid snapshot generation");
	}
	function active() {
		return db
			.prepare(
				"SELECT generation,manifest,guard FROM terminal WHERE singleton=1",
			)
			.get();
	}
	return {
		active,
		inventory() {
			const pending = db
				.prepare(
					"SELECT count(*) AS n FROM sales s LEFT JOIN delivery d ON s.id=d.id WHERE coalesce(d.complete,0)=0",
				)
				.get().n;
			const carts = db.prepare("SELECT * FROM carts").all();
			return {
				pending,
				carts,
				revision: versionOfSales(),
				record: db
					.prepare("SELECT cipher FROM handover WHERE singleton=1")
					.get()?.cipher,
			};
		},
		mark(revision, cipher) {
			db.exec("BEGIN IMMEDIATE");
			try {
				assert(versionOfSales() === revision);
				db.prepare("INSERT OR REPLACE INTO handover VALUES(1,?)").run(
					cipher,
				);
				db.exec(
					"UPDATE register_state SET revision=revision+1; COMMIT",
				);
			} catch (error) {
				if (db.isTransaction) db.exec("ROLLBACK");
				throw error;
			}
		},
		backup() {
			return require("./cutover.cjs").checkpoint(db, file + ".backup");
		},
		begin(id) {
			assert(id && id !== active().generation);
			db.exec(
				"DELETE FROM pages WHERE generation IS NOT (SELECT generation FROM terminal)",
			);
			staging = id;
		},
		stage(id, resource, page, cipher) {
			assert(staging && id === staging);
			db.prepare("INSERT INTO pages VALUES(?,?,?,?)").run(
				id,
				resource,
				page,
				cipher,
			);
		},
		publish(id, manifest, pages) {
			assert(staging && id === staging);
			db.exec("BEGIN IMMEDIATE");
			try {
				const actual = db
					.prepare(
						"SELECT resource,count(*) AS n,min(page) AS first,max(page) AS last FROM pages WHERE generation=? GROUP BY resource",
					)
					.all(id);
				assert(
					actual.length === Object.keys(pages).length &&
						actual.every(
							(r) =>
								r.first === 0 &&
								r.n === pages[r.resource] &&
								r.last === r.n - 1,
						),
				);
				db.prepare(
					"UPDATE terminal SET generation=?,manifest=?,guard=NULL WHERE singleton=1",
				).run(id, manifest);
				db.prepare("DELETE FROM pages WHERE generation<>?").run(id);
				db.exec("COMMIT");
				staging = null;
			} catch (error) {
				if (db.isTransaction) db.exec("ROLLBACK");
				throw error;
			}
		},
		page(id, resource, page) {
			const hit = db
				.prepare(
					"SELECT cipher FROM pages WHERE generation=? AND generation=(SELECT generation FROM terminal) AND resource=? AND page=?",
				)
				.get(id, resource, page);
			assert(hit);
			return hit.cipher;
		},
		guard(id, cipher) {
			assert(
				db
					.prepare("UPDATE terminal SET guard=? WHERE generation=?")
					.run(cipher, id).changes === 1,
			);
		},
		claim(id, scope, warehouse, request, attempts, token, now) {
			db.exec("BEGIN IMMEDIATE");
			try {
				assert(active().generation === id);
				const updated = db
					.prepare(
						"UPDATE sales SET attempts=attempts+1 WHERE id=? AND scope=? AND warehouse=? AND attempts=? AND NOT EXISTS (SELECT 1 FROM delivery WHERE id=? AND (complete=1 OR expires>?))",
					)
					.run(request, scope, warehouse, attempts, request, now);
				if (updated.changes)
					db.prepare(
						"INSERT OR REPLACE INTO delivery VALUES(?,?,?,0)",
					).run(request, token, now + 120000);
				db.exec("COMMIT");
				return updated.changes === 1;
			} catch (error) {
				if (db.isTransaction) db.exec("ROLLBACK");
				throw error;
			}
		},
		finish(id, scope, warehouse, request, token, complete, cipher) {
			db.exec("BEGIN IMMEDIATE");
			try {
				assert(active().generation === id);
				assert(
					db
						.prepare(
							"UPDATE delivery SET lease='', expires=0,complete=? WHERE id=? AND lease=? AND complete=0 AND lease<>''",
						)
						.run(complete ? 1 : 0, request, token).changes === 1,
				);
				assert(
					db
						.prepare(
							"UPDATE sales SET cipher=? WHERE id=? AND scope=? AND warehouse=?",
						)
						.run(cipher, request, scope, warehouse).changes === 1,
				);
				db.exec("COMMIT");
			} catch (error) {
				if (db.isTransaction) db.exec("ROLLBACK");
				throw error;
			}
		},
		readSales(id, scope, warehouse) {
			assert(active().generation === id);
			return {
				revision: versionOfSales(),
				cart:
					db
						.prepare("SELECT cipher FROM carts WHERE scope=?")
						.get(scope)?.cipher ?? null,
				sales: db
					.prepare(
						"SELECT s.id,s.scope,s.cipher,s.attempts,d.expires FROM sales s LEFT JOIN delivery d ON s.id=d.id WHERE s.warehouse=? ORDER BY s.rowid DESC",
					)
					.all(warehouse),
			};
		},
		// Revision covers every cashier and reservation in this installation.
		change(
			id,
			scope,
			warehouse,
			revision,
			cart,
			request,
			sale,
			returnOf,
			completedExchange,
		) {
			db.exec("BEGIN IMMEDIATE");
			try {
				assert(
					active().generation === id && versionOfSales() === revision,
				);
				if (request && sale) {
					if (returnOf) {
						assert(
							db
								.prepare(
									"SELECT 1 FROM sales s JOIN delivery d ON d.id=s.id WHERE s.id=? AND s.scope=? AND s.warehouse=? AND d.complete=1",
								)
								.get(returnOf, scope, warehouse),
						);
					} else {
						assert(
							db
								.prepare("SELECT 1 FROM carts WHERE scope=?")
								.get(scope),
						);
					}
					db.prepare(
						"INSERT INTO sales(id,scope,warehouse,cipher) VALUES(?,?,?,?)",
					).run(request, scope, warehouse, sale);
					if (completedExchange)
						db.prepare(
							"INSERT INTO delivery(id,lease,expires,complete) VALUES(?, '', 0, 1)",
						).run(request);
					checkpoint("sale");
				}
				if (request && !sale) {
					assert(
						db
							.prepare(
								"DELETE FROM sales WHERE id=? AND scope=? AND warehouse=? AND attempts=0",
							)
							.run(request, scope, warehouse).changes === 1,
					);
				} else {
					if (cart)
						db.prepare(
							"INSERT OR REPLACE INTO carts VALUES(?,?)",
						).run(scope, cart);
					else
						db.prepare("DELETE FROM carts WHERE scope=?").run(
							scope,
						);
					checkpoint("cart");
				}
				db.exec("UPDATE register_state SET revision=revision+1");
				checkpoint("revision");
				db.exec("COMMIT");
			} catch (error) {
				if (db.isTransaction) db.exec("ROLLBACK");
				throw error;
			}
		},
		close() {
			db.close();
		},
	};
}
module.exports = { snapshots };
