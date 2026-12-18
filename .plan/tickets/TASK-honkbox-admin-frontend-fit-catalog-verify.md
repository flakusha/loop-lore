<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox admin frontend fit catalog verify

**Status:** In Progress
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

- [x] M11: per-model fit rows by slug (null = unknown, never 0).
- [x] M11: catalog search/detail gated on advertised sources; missing
      license/size/digest presented as unknown/unverified.
- [ ] M11: `POST …/downloads/plan` proxy forcing `dry_run:true`.
- [x] M12: downloads-verify admin proxy op beside create/cancel via the
      existing `loadTarget`/`outcomeView`, with gated/scrubbed verdict parity
      with the create/cancel tests.
- [ ] Tests passing; documentation updated.

## 2026-12-19 implementation (M11 + M12)

- M11: per-model fit rows by slug (null = unknown, never 0) and catalog
  search/detail gated on advertised sources in `admin-honkbox.ts`.
- M12: downloads-verify admin proxy op beside create/cancel
  (`honkbox-models.ts` route + panel verify op, `loadTarget`/`outcomeView`).
- Unticked: the `POST …/downloads/plan` proxy AC — the panel posts
  `dryRun:true` to the existing create proxy client-side; a dedicated
  server-forced `dry_run` plan endpoint was not built. Documentation
  clause also unticked.
- Verification: `admin-honkbox.test.ts`, `honkbox-models.test.ts` in the
  607-pass combined sweep; scoped eslint exit 0.
