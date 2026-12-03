<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness intercom board source of truth

**Status:** Not Started

**Git Issue:** none — decision pending, see TASK-harness-git-issue-registry-push-or-drop
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Make the CLI-claimed lane subset the board source of truth and let `giwt intercom gc` age out hand-written claims, so the board stops showing 819/826 rows with owner `?`.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-capabilities-pre-promotion-2026-12-03-addendum-tracking.md`): the intercom store is dual-nature. The CLI is CODE — `giwt intercom claim` is O_EXCL atomic create (`node_modules/giwt/src/intercom/claims.ts`), `done` writes `FIXED-<lane>.md` + event, `gc` applies retention, `cmd-report.ts:55` prints a derived board. But only 7/568 LANE and 5/652 FIXED files carry the CLI `owner=` header; the rest is hand-written scratch prose. `WHO-DOES-WHAT.md` (24 KB) is hand-written with zero code readers. `.tmp/intercom-legacy/` (238 files) is dead with no readers — historic lanes unreachable by the board.

**Acceptance Criteria:**

- [ ] Board (`cmd-report`/equivalent) reads ONLY CLI-claimed lanes (files carrying the `owner=` header); hand-written LANE files without a claim are listed as unclaimed or excluded, never as owned rows.
- [ ] `gc` ages out stale claims (TTL/heartbeat) so a dead lane stops looking live; legacy dir explicitly excluded (or migrated then removed).
- [ ] `WHO-DOES-WHAT.md` is either generated from the claimed set or deleted; no hand-maintained board copy.
- [ ] Unit tests: claimed lane appears with owner; unclaimed file excluded; expired claim GCd.
- [ ] `bun run check` green.

## Related Files

- `node_modules/giwt/src/intercom/` (`claims.ts`, `cmd-report.ts`, `gc.ts`) — fix site is the giwt package
- `.tmp/intercom/` (symlink to `~/.local/state/giwt/intercom/loop-lore-*/`)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03-addendum-tracking.md`, `TASK-structured-lane-ticket-linkage-and-single-canonical-ticket-i` (Done: canonical id linkage — build on it, do not re-decide), `epic-harness-integration.md`
