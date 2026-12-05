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

- [ ] TOCTOU: gate verdict is per-request; a flip mid-listing is acceptable (next request sees the new state).
- [ ] security: fail closed — if the gate errors, treat as gated (do not leak rows).
- [ ] authorization: owner must still see own NSFW characters; admin/solo unchanged.
- [ ] parallelism: single SELECT additions only, no new locks.
- [ ] lock/unlock lifecycle: none (read-only paths).
- [ ] partial failure: filter composed into existing base query; count and page share it.
- [ ] rollback: revert removes the filter; no schema change.
- [ ] stale state: runtime NSFW config read per request (no caching).
- [ ] data races: none (no shared mutable state).
- [ ] idempotency: pure read filter.
- [ ] observability: no new logging surface needed.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
**Resolution:** Already fixed on dev by landings 77b77dbe1, 3c3b5bce5, f3e087b23.
