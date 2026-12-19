<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: 1.0.0 GAP: verify multi-assistant and multi-LLM chat rows

**Status:** Done
**Status Note (2026-11-18):** Verification corrected the premise: all twelve variants are declared and selectable (`src/chat/types/variants.ts:83-216`, `src/frontend/pages/new-chat/entry-point.ts:19-32`) and per-actor model overrides exist. Open at that time: `gm_config.validation.harness` had a prompt consumer but no setter, and the participant picker had no actor-kind filter; both have since shipped.
**Status Note (2026-11-29):** Both named legs verified on dev `d43023a2`: validation-harness capture (`src/views/new-chat.html:142-151`, `src/frontend/pages/new-chat/submit.ts:122-131`) and the actor-kind filter (`src/frontend/actor-kind.ts:26-39`, `src/frontend/pages/new-chat/selection.ts:233-257`, `src/frontend/alpine/chat-participants.ts:28-29,39-55`, row field `src/routes/chats/participants.ts:77-81`). The one uncovered leg — a filtered assistant row emitted as the chosen participant — is now tested at `src/frontend/alpine/chat-participants.test.ts:410-439`; details in `TASK-verify-actor-kind-participant-filter.md` and `.tmp/intercom/FIXED-actor-kind-filter-2026-11-29.md`.
**Status Note (2026-12-10):** Flipped to Done (followups-1210 batch 2) — both legs re-verified in-branch: validation-harness setter sends `gmConfig.validation.harness` (`src/frontend/pages/new-chat/submit.ts:123-132`); picker filter `filterActorsByKind` (`src/frontend/actor-kind.ts:26-39`, assistant = `agent_type` Ai). Related `TASK-verify-actor-kind-participant-filter.md` and `TASK-expose-validation-harness-name.md` are Done.
**Status Note (2026-12-13):** Re-verified in-branch (worktree `first-batch-1213`). All twelve variants are declared in `src/chat/types/variants.ts:21-216` (rows 6-12: `llm_only`, `llm_only_group`, `llm_only_group_gm`, `character`, `character_group`, `rpg`, `rpg_group`) and selectable via `src/frontend/pages/new-chat/entry-point.ts:19-32`; per-actor model overrides ship as `actorModels` (`src/chat/types/config.ts:206`, `src/generation/auto-gen/story-mode.ts:58-60`, `src/story/game-master/gm/decisions/llm.ts:23`); the assistant cast filter is `filterActorsByKind` (`src/frontend/actor-kind.ts:26-39`). `src/group-chat/` (mention parsing + turn selection) is present and green. Tests: `bun test src/chat/variants.test.ts src/group-chat/ src/generation/auto-gen/multi-assistant-cascade.test.ts src/frontend/pages/new-chat/` — 133 pass / 17 skip / 0 fail.
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Variants 6-12 are declared and selectable; both formerly open legs — the inert `gm_config.validation.harness` value and the participant-picker actor-kind filter — are verified shipped (2026-11-29; see Status Notes). Related: epic-chat-variants-taxonomy.md, epic-group-chat.md, `TASK-expose-validation-harness-name`. Caveats: TOCTOU: variant rows verified against code at verification time; concurrent variant edits re-trigger verification. Security: multi-LLM routing respects per-model access permissions. Authorization: assistant participation gated by chat inclusion. Parallelism: fixture-driven verification; no shared state. Partial failure: unverified rows re-open individually, verified rows stay closed. Rollback: verification only; no behavior change. Observability: per-row verify/re-open outcome logged.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
