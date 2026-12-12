# Bridge 3.2 rollback
Use your own previous verified version if available.
Keep the existing private audience, DB binding and secrets. Pause writers and inspect agent_jobs and write_requests for active leases, unresolved results and successful writes. Keep the new tables and both legacy tables intact. Reconcile outstanding requests with Outline before any replay.
For emergency read-only rollback set DOT_WRITE_COLLECTION to off and redeploy the saved 3.1 version with that environment revision. Confirm ping, auth and a read. 3.1 cannot see 3.2 receipts or per-agent state. Do not resume writes on 3.1 without manually reconciling both histories. Prefer rolling forward to 3.2 and rechecking the new state. No destructive down migration.
