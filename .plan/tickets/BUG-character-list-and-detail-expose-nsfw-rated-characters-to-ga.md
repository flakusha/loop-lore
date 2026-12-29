<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Character list and detail expose NSFW-rated characters to gated principals

**Status:** Done
**Priority:** high
**Effort:** Medium

**Summary:**

BUG(nc-nsfw-characters-filter): GET /api/actors (src/routes/characters/list.ts) applies owner/visibility scoping but NO content-rating filter, and GET /api/actors/:actorId (src/routes/characters/read.ts) checks only visibility — so a principal who fails the NSFW gate (canAccessNsfw: nsfw_disabled, underage, never accepted the age gate, moderation state) can list and read NSFW-rated character metadata.

Contrast (pinned by regression test 204400f00, encounters.gate-regression.test.ts): the NSFW encounters world-list endpoint refuses a gated principal server-side with 403 'NSFW access denied: nsfw_disabled' — the filter there is server-side, not client-side hiding. The characters surface has no equivalent.

Expected: gated principals get NSFW-rated characters (explicit content_rating nsfw_* only; unrated/SFW stay visible) excluded from the list (count/pagination consistent), and a direct get of an NSFW-rated character answers exactly what the gated encounters detail route answers (403 'NSFW access denied: `<reason>`'). Verified adults and the disabled-gate branch unchanged. Search/sort/filter query paths must use the same base query so nothing leaks through params.

**Caveats:**

- [x] TOCTOU: gate verdict is per-request; a flip mid-listing is acceptable (next request sees the new state).
- [x] security: fail closed — if the gate errors, treat as gated (do not leak rows).
- [x] authorization: owner must still see own NSFW characters; admin/solo unchanged.
- [x] parallelism: single SELECT additions only, no new locks.
- [x] lock/unlock lifecycle: none (read-only paths).
- [x] partial failure: filter composed into existing base query; count and page share it.
- [x] rollback: revert removes the filter; no schema change.
- [x] stale state: runtime NSFW config read per request (no caching).
- [x] data races: none (no shared mutable state).
- [x] idempotency: pure read filter.
- [x] observability: no new logging surface needed.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Resolution

Already fixed on dev by landings `77b77dbe1`, `3c3b5bce5`, `f3e087b23`.

- `src/routes/characters/list.ts:87-107` — gated principal gets a server-side filter on both `countQuery` and `listQuery` (shared base query): excludes explicit `NSFW_RATINGS` unless `content_rating` is null/non-NSFW or `owner_id = userId`; count and page stay consistent. Guest/no id fails closed (`allowed: false` at `:87-89`).
- `src/routes/characters/read.ts:97-106` — non-admin/non-owner reading an explicitly NSFW-rated actor runs `canAccessNsfw` and returns the gated encounters shape (`nsfwAccessErrorResponse`, 403 `NSFW access denied: <reason>`).
- Tests: `src/routes/characters/nsfw-filter.test.ts` (including absent-config fail-closed case at `:244-258`); 83 pass / 0 fail combined targeted run recorded in `.tmp/intercom/FIXED-1230-A-security.md`.
