<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Federation typed reservation rejections and static executor 500s

**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-route-error-boundaries-1228p.md
**Related:** `TASK-emotion-avatar-typed-input-error.md`, `TASK-wardrobe-binding-error-typing-and-location-403.md`
**Tags:** federation, routes, errors, security
**Caveats:** typed 403/409/400 responses preserve existing origin-bearing messages; unexpected failures log server-side and return static 500; ticket-index sync deferred to post-merge

**Summary:**
Replace plain `Error` reservation rejections in `src/federation/sharing.ts`
with typed domain errors and map them by `instanceof` in
`src/routes/federation-mesh.ts`; stop `classifyExecutorFailure` in
`src/routes/federation-peer-work.ts` from echoing raw executor messages.

**Context:**
Plan slice S1 from `.tmp/intercom/PLAN-next-cycle-1228p.md`. Mesh route
status was inferred from error-message substring matching and fell back to a
raw-message 400 that leaked DB/network text; the peer-work catch-all 500
echoed `error.message`. Shares the `internalError` static-500 convention with
the avatar and wardrobe typed-error slices. Ticket-index reconciliation is
deferred to post-merge (linked worktree; no `giwt sync` run here).

**Acceptance Criteria:**

- [x] Reservation rejections are typed (`UntrustedPeerError` → 403,
      `PeerCapacityError` → 409, `PeerRequestError` → 400) and mesh status is
      mapped by `instanceof`, not message substrings
- [x] Pinned message substrings in `sharing.test.ts` remain intact
- [x] Unexpected mesh failures log through `internalError` and return static
      500; peer-work executor failures return static text, never raw SQL/driver
      text
- [x] `500: ErrorResponse` declared on the mesh reserve response map
- [x] Regression tests prove no raw DB/driver text reaches the wire
- [x] Targeted tests, backend typecheck, dprint and eslint green

## Resolution

Shipped in `80c5bc38b3a8a40973a89c2c73f4b00d2c5ee43b`
(`fix(federation): type reservation rejections, stop executor error leaks`).
Root cause: `createInboundReservation` threw plain errors, so the mesh route
inferred 403/409 from message substrings and leaked raw error text in its
fallback 400; the peer-work catch-all 500 echoed executor `error.message`.
Fixed with typed `UntrustedPeerError`, `PeerCapacityError`, `PeerRequestError`
and `instanceof` mapping, static 500 bodies via `internalError`, and static
peer-work failure text.

Verification (from `.tmp/intercom/FIXED-next-cycle-1228p-L1-federation.md`):
`bun test --isolate` across the four federation suites → 109 pass / 0 fail
across 4 files (initial 108 pass; +1 after review fix restoring 400 for
invalid origin/zero size); `bun run typecheck:backend` exit 0; dprint check
and eslint clean on changed files. Evidence:
`.tmp/intercom/FIXED-next-cycle-1228p-L1-federation.md`. Ticket-index sync
deferred to post-merge.