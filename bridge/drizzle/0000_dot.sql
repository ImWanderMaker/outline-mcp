CREATE TABLE dot_jobs (
 hash TEXT PRIMARY KEY, status TEXT NOT NULL, token TEXT, expires INTEGER,
 attempts INTEGER NOT NULL, retry_at INTEGER, reason TEXT, updated INTEGER NOT NULL,
 finished INTEGER, operation TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX dot_active ON dot_jobs ((1)) WHERE status IN ('pending','writing','uncertain');
--> statement-breakpoint
CREATE TABLE dot_writes (
 operation TEXT PRIMARY KEY, hash TEXT NOT NULL, fingerprint TEXT NOT NULL,
 document TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, result TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX dot_created ON dot_writes(title) WHERE kind='create_document';
