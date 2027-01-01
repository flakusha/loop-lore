<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# FEAT: Queryable Audit Store

**Status:** Done
**Priority:** high
**Effort:** Large
**Summary:** Queryable Audit Store
**Context:** Epic proposed:epic-audit-store; tags audit, logging.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Resolution covers only the admin query route (`src/routes/admin/audit.ts`); append-only taxonomy, INSERT-only triggers, retention and JSON/CSV export remain out of scope. Do not amend `BUG-getauditlog-performedby-exposed-to-moderators` (downgraded to design discussion).
**Epic:** (none — proposed epic never materialized)
**Epic Note:** original value "proposed:epic-audit-store" preserved 2026-10-23; no epic file exists.
**Tags:** audit, logging

## Summary

Implement queryable, tamper-evident audit log (who/called what/on what/result); distinct from logger/.
Source: docs/meta/assessments/agentic-workspace.md.

## Resolution

Already implemented on dev — verified 2026-09-19 docs-gap reconcile audit (epic-docs-vs-plan-gap-audit-2026-09-19.md):

- src/routes/admin/audit.ts + audit.test.ts
- src/routes/nsfw-moderation/audit.ts

2026-12-13 premise correction: the resolution proves only the admin query route. It does not establish an append-only taxonomy, INSERT-only triggers, a retention policy, or JSON/CSV export. Those remain unowned scope (XG-03); link an admin/analytics epic when an owner is named. No git issue state change in this amendment.

## Acceptance Criteria

- [ ] Implementation complete (admin query route only)
- [ ] Tests passing
- [ ] Documentation updated (scope caveat recorded)

## Remaining Scope (unowned)

- [ ] Append-only audit taxonomy.
- [ ] INSERT-only triggers preventing updates/deletes.
- [ ] Retention policy.
- [ ] JSON/CSV export.
- [ ] Admin/analytics epic link when an owner is named.
