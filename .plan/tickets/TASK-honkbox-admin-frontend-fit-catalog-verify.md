<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox admin frontend fit catalog verify

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

M11+M12 from `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md`
(backend halves shipped; the frontend discards the payloads). Routes and
clients exist (`honkbox-models.ts:410-476,561`, `catalog-search.ts`,
`downloads.ts` dry-run/digest) but the admin frontend `summarize()` reduces
them to counts (`admin-honkbox.ts:249-259`). Also, honkbox
`POST /v1/downloads/verify` has a finished client (`downloads.ts:594-624`)
but the route operation union lacks `verify`
(`honkbox-models.ts:76-81`).

**Context:**

M12 rides along with M11 per the consolidated plan. No auto
role/quant/unload side effects from any new surface.

**Acceptance Criteria:**

- [ ] M11: per-model fit rows by slug (null = unknown, never 0).
- [ ] M11: catalog search/detail gated on advertised sources; missing
      license/size/digest presented as unknown/unverified.
- [ ] M11: `POST …/downloads/plan` proxy forcing `dry_run:true`.
- [ ] M12: downloads-verify admin proxy op beside create/cancel via the
      existing `loadTarget`/`outcomeView`, with gated/scrubbed verdict parity
      with the create/cancel tests.
- [ ] Tests passing; documentation updated.
