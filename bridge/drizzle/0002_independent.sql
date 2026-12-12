CREATE TABLE agent_jobs (
 agent TEXT NOT NULL, hash TEXT NOT NULL, status TEXT NOT NULL, token TEXT, expires INTEGER,
 attempts INTEGER NOT NULL, retry_at INTEGER, reason TEXT, updated INTEGER NOT NULL,
 finished INTEGER, PRIMARY KEY(agent,hash)
);
--> statement-breakpoint
CREATE TABLE write_requests (
 rid TEXT PRIMARY KEY, agent TEXT NOT NULL, job TEXT, kind TEXT NOT NULL,
 resource TEXT NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL,
 lease TEXT, expires INTEGER, started INTEGER NOT NULL, updated INTEGER NOT NULL,
 attempts INTEGER NOT NULL, result TEXT, reason TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX document_lease ON write_requests(resource) WHERE status IN ('writing','uncertain');
--> statement-breakpoint
CREATE INDEX job_requests ON write_requests(agent,job,updated);
