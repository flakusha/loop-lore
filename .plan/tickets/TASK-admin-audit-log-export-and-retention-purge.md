<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: admin audit-log export (JSON/CSV, redacted) + 365-day retention purge

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** security, authorization, partial failure, observability

**Summary:**

Admin-only JSON/CSV export of the audit log over a field allowlist with secret/PII fields redacted (raw payloads never exported), plus a retention job purging rows older than 365 days. Decision settled: PLAN-index-1214g S4.6.

**Context:**

Evidence: src/routes/admin/audit.ts has read routes only, no export handler (grep 2026-12-14); retention via src/logger/retention.ts pattern. Read-defect BUGs already ticketed separately (BUG-GETAUDITLOG-..., BUG-MEMORY-AUDIT-LOG-...); this ticket is the export+retention feature only. Sources: .tmp/intercom/PLAN-index-1214g.md S2 #6, .tmp/research/similar-projects-and-gaps-2026-12-13.md XG-03, both 1216 scout inventories.

**Acceptance Criteria:**

- [ ] Export endpoint admin-only, field allowlist, secret/PII redaction tested
- [ ] Retention purge job removes rows older than 365 days
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 7c851fc
