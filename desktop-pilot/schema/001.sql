CREATE TABLE pilot (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 launches INTEGER NOT NULL CHECK(launches>=0),
 preview TEXT
) STRICT;
INSERT INTO pilot VALUES (1,0,NULL);
PRAGMA user_version=1;
