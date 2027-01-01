<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: turn_skip Cascade Integration

**Status:** In Progress
**Priority:** high
**Effort:** Medium (cascade wiring + slot release + beat budget)
**Summary:** Cascade integration of the `turn_skip` event across the system: group-chat slot release when all actors pass, solo-chat beat-budget bookkeeping, and the `filterPassedActors` promotion. Builds on `TASK-turn-skip-event` rather than greenfield.
**Context:** Referenced by `epic-actor-turn-skip.md` Work Item list as `TASK-turn-skip-cascade` (line 68) and Concrete Implementation table row 3 (line 122). Listed as `TBD — needs filing` in the gap-audit (2026-09-23). The cascade is the second foundational layer — once the event exists, the cascade turns it into system-wide effects (slot release, beat bookkeeping). Gate interlock and composer UI both depend on it.

**Acceptance Criteria:**
- [x] Group-chat slot release: when every active actor posts a `turn_skip` event, the chat advances to the next round (or closes if no further actors remain). — `filterPassedActors` (`src/generation/auto-gen/pass-filter.ts:48`) removes skip-actors; when none remain the cascade stops and emits `cascade.slot.released` (`src/generation/auto-gen/group-cascade.ts:197-214`, `source: "all_passed"`). Implemented as cascade-stop + release telemetry, not a literal round counter.
- [x] Solo-chat beat budget: `turn_skip` consumes one beat from the active actor's per-chat budget; the budget gate (`TASK-turn-skip-gate-interlock`) reads the post-cascade state. — fresh skips record `cascade.beat.consumed` (`src/chat/service/crud/turn-skip.ts:196`); the beat count is the telemetry counter `countTurnSkipsForActor` (`src/chat/service/crud/turn-skip.ts:240`), resolved as such in the epic (2026-09-25).
- [x] `filterPassedActors` promotion: the existing `[PASS]` convention is migrated to read from the `turn_skip` event log; no parallel state. — `src/generation/auto-gen/pass-filter.ts:48` reads `turn_skip` events; `src/generation/auto-gen/pass-filter.test.ts:28` pins the promotion.
- [x] Idempotency: posting the same `turn_skip` twice is a no-op (dedup by `actorId + chatId + timestamp`). — no-op holds: `recordTurnSkip` dedups via the `idempotency_key` bucket `dedupKey(chatId, actorId, mode)` (`src/chat/service/crud/turn-skip.ts:60,185`) plus the latest-message guard, returning `deduped: true` and emitting `cascade.dedup.skip` (`turn-skip.ts:138-151`). Key deviation: the bucket key is `chatId + actorId + mode` + latest-message guard, not `actorId + chatId + timestamp`; the functional no-op contract holds.
- [x] Telemetry: `cascade.slot.released`, `cascade.beat.consumed`, `cascade.dedup.skip` events. — all three emitted (`group-cascade.ts:214`, `turn-skip.ts:196`, `turn-skip.ts:144`).
- [ ] Unit + integration tests cover: group-chat slot release, solo beat bookkeeping, idempotency, and the `[PASS]`-migration path. — GAP: beat bookkeeping, idempotency and the `[PASS]`-migration are covered (`src/chat/service/crud/turn-skip.test.ts:244,258,304`; `src/generation/auto-gen/pass-filter.test.ts:28`) but no test exercises the group-chat slot-release branch — no test file references `cascade.slot.released`.
- [ ] `bun run check` green. — not verified by the reconciliation lane; left unticked.

**Epic:** epic-actor-turn-skip
**Tags:** turn-skip, cascade, slot-release, beat-budget, group-chat, solo-chat, filterPassedActors
**Related:** TASK-turn-skip-event, TASK-turn-skip-gate-interlock, TASK-turn-skip-composer-ui, epic-actor-turn-skip.md:68

## Status Notes

Reconciled against dev source 2026-11-29 (lane nc-turn-send-gate commit 1): five of seven ACs hold with code evidence above; two left unticked — (6) the group-chat slot-release branch has no test asserting `cascade.slot.released`, and (7) `bun run check` was not run by this lane. Status stays In Progress until those close.


git issue: ff44a6e
