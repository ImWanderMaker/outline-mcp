CREATE TABLE live_state(slot INTEGER PRIMARY KEY, digest TEXT NOT NULL, checked INTEGER, seq INTEGER);
--> statement-breakpoint
CREATE TABLE wakeups(id TEXT PRIMARY KEY, due INTEGER NOT NULL, state TEXT NOT NULL, finished INTEGER);
--> statement-breakpoint
CREATE TABLE reads(seq INTEGER PRIMARY KEY, attempts INTEGER DEFAULT 0, lease TEXT, until_ms INTEGER, result TEXT, checked INTEGER);
