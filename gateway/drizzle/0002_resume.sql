UPDATE inbox SET status='reference' WHERE kind='revisions.create' AND status IN ('waiting','diagnosed');
--> statement-breakpoint
UPDATE inbox SET status='waiting' WHERE status='diagnosed' AND seq=(SELECT seq FROM inbox WHERE kind='documents.update' ORDER BY modified DESC,seq DESC LIMIT 1) AND NOT EXISTS(SELECT 1 FROM live_state);
