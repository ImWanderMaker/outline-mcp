CREATE TABLE inbox (
 seq INTEGER PRIMARY KEY, delivery TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
 received INTEGER NOT NULL, modified INTEGER NOT NULL, digest TEXT, due INTEGER NOT NULL,
 status TEXT NOT NULL, elapsed INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX inbox_status ON inbox(status,due);
--> statement-breakpoint
CREATE TABLE checkpoint (
 slot INTEGER PRIMARY KEY CHECK(slot=1), digest TEXT NOT NULL, modified INTEGER NOT NULL, last INTEGER
);
--> statement-breakpoint
CREATE TRIGGER accept_once AFTER INSERT ON inbox WHEN NEW.status='received'
BEGIN
 UPDATE inbox SET status=CASE
   WHEN NEW.modified < (SELECT modified FROM checkpoint) THEN 'stale'
   WHEN NEW.digest IS NULL THEN 'empty'
   WHEN NEW.digest=(SELECT digest FROM checkpoint) THEN 'unchanged'
   WHEN NEW.digest=(SELECT digest FROM inbox WHERE status='waiting' ORDER BY seq DESC LIMIT 1) THEN 'duplicate'
   ELSE 'waiting' END WHERE seq=NEW.seq;
 UPDATE inbox SET status='superseded' WHERE seq<NEW.seq AND status='waiting'
   AND (SELECT status FROM inbox WHERE seq=NEW.seq) IN ('empty','unchanged','waiting');
 UPDATE checkpoint SET modified=MAX(modified,NEW.modified) WHERE slot=1;
END;
