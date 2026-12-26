# FIXED-items-multi-select-2026-12-26

Backend batch delete for actor-items and story-items via generic entity-routes batch-remove plugin.

- New: src/routes/entity-routes/batch-remove.ts — POST {prefix}/:parentPrefix/:parentId/:entityPath/batch/delete, body {ids}, cap 200, per-id ownership/NSFW gating via writeGuard, returns BulkResult {ok, succeeded, failed}.
- Registered in src/routes/entity-routes/index.ts.

Frontend deferred (templates not touched). Commit via giwt commit-wt signed "feat(items): add multi-select bulk delete" pending.