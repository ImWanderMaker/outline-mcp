CREATE TABLE subs(id TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE, sealed TEXT NOT NULL, verified INTEGER NOT NULL, expiry INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE audit(kind TEXT PRIMARY KEY, at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE signals(seq INTEGER PRIMARY KEY, eventId TEXT UNIQUE, sub TEXT, started INTEGER, code INTEGER, attempts INTEGER DEFAULT 0, finished INTEGER);
