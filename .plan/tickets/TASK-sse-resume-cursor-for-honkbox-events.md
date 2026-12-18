<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: SSE resume cursor for honkbox events

**Status:** In Progress
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-realtime-transports
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Scope: readHonkboxFrames sends Last-Event-ID or since; snapshot fallback stays for cursor-less servers. AC: reconnect replays only missed events. Depends: honkbox T4 SSE resume cursor.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated

## Engine research addendum (2026-11-25)

- Server bounded replay exists; re-evaluate the blocker around client cursor, reconnect and snapshot fallback for older servers.
- SSE stays telemetry only; durable publication proof is the manifest and artifact bytes.

## 2026-11-27 verification addendum

- Server side shipped and verified: honkbox `jobs.rs:118-160` documents and implements the `?since=` / `Last-Event-ID` reconnect cursor with bounded replay (`replay_since`). Unblocked from Blocked: the remaining work is purely the loop-lore client cursor (`parseSseEnvelope` drops the `id:` line today; zero `since=` hits in `src/integrations/honkbox/`) + reconnect + snapshot fallback.

## 2026-12-18 honkbox gaps audit (M21)

- Transport already sends `?since=`/`Last-Event-ID` (`provider.ts:524,537`),
  but the ingest path never captures frame ids and dispatch opens cursor-less
  (`honkbox-image-dispatch.ts:120`); server bounded replay is shipped.
- Scope: surface the envelope `id:`, pass it as `since` on the one reconnect;
  snapshot reconcile stays the fallback.
- [x] Replay fixture shows missed-events-only after reconnect.
- [x] Cursor-less server still completes via snapshot reconcile.
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M21.

## 2026-12-19 implementation (M21 loop-lore half)

- `readHonkboxFramesResuming` (provider.ts) captures the last frame id
  and reconnects once with `?since=`/`Last-Event-ID`; image dispatch
  consumes it at the ingest call site (`honkbox-image-dispatch.ts:206`),
  snapshot reconcile remains the fallback for cursor-less servers.
- Verification: `provider.test.ts` replay fixture (reopens with
  `?since=evt-1`) + dispatch/resuming suites in the combined targeted
  sweep; `typecheck:backend` exit 0.
