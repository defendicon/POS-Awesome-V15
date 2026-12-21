CREATE TABLE storage_values (
 scope TEXT NOT NULL,
 key TEXT NOT NULL,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(scope,key)
) STRICT, WITHOUT ROWID;
PRAGMA user_version=2;
