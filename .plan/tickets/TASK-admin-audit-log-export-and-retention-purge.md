<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: admin audit-log export (JSON/CSV, redacted) + 365-day retention purge

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Caveats:** security, authorization, partial failure, observability

**Summary:**

Admin-only JSON/CSV export of the audit log over a field allowlist with secret/PII fields redacted (raw payloads never exported), plus a retention job purging rows older than 365 days. Decision settled: PLAN-index-1214g S4.6.

**Context:**

Evidence: src/routes/admin/audit.ts has read routes only, no export handler (grep 2026-12-14); retention via src/logger/retention.ts pattern. Read-defect BUGs already ticketed separately (BUG-GETAUDITLOG-..., BUG-MEMORY-AUDIT-LOG-...); this ticket is the export+retention feature only. Sources: .tmp/intercom/PLAN-index-1214g.md S2 #6, .tmp/research/similar-projects-and-gaps-2026-12-13.md XG-03, both 1216 scout inventories.

**Acceptance Criteria:**

- [x] Export endpoint admin-only, field allowlist, secret/PII redaction tested — `auditExportRoutes` in `src/routes/admin/audit-export-routes.ts` (allowlist `:20`, `redactExportText` `:35`), wired in `src/routes/admin/audit.ts:161`, UI buttons in `src/frontend/alpine/admin-audit.ts`; covered by `src/routes/admin/audit.test.ts`
- [x] Retention purge removes rows older than 365 days — `runAuditRetentionPurge` (`src/logger/audit-retention.ts:36-44`) delegates chunked deletion to `runLogRetentionCleanup`; the daily `logs.retention` job subsumes >365d rows for windows <=365d.
- [ ] Implementation complete
- [x] Tests passing — `src/routes/admin/audit.test.ts` (export + retention), `src/logger/audit-retention.test.ts`, `src/frontend/alpine/admin-audit.test.ts`
- [x] Documentation updated — `docs/reference/api.md:195` (`/api/v1/admin/audit/export`) and retention caveat in `src/logger/audit-retention.ts:14-21`


git issue: 7c851fc

## Status Note

Export landed on dev (`9c78f1322` backend + `b8563f12b` frontend wiring): `src/routes/admin/audit-export-routes.ts` (field allowlist + redaction, `admin.system`) and JSON/CSV + Details buttons in `src/frontend/alpine/admin-audit.ts`. Retention: `runAuditRetentionPurge` in `src/logger/audit-retention.ts` implements the fixed 365-day window, and the daily `logs.retention` job subsumes >365d rows for windows <=365d; a dedicated 365d cron is intentionally deferred (documented in `src/logger/audit-retention.ts:14-21`), AC2 is satisfied by the explicit purge entry point plus the daily subsumption; AC3 stays open only for the intentionally deferred dedicated 365d cron decision (reconciled 2026-12-31).
