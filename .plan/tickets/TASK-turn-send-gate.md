<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Turn send gate (block send/accept, allow edit)

**Summary:** (see ## Summary below)
**Context:** (see ## Status Notes below)
**Acceptance Criteria:** (see ## Acceptance Criteria below)
**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-actor-turn-skip

## Summary

The turn system must block message send/accept (frontend AND backend) while a turn is not sendable — pending VN choice resolution, strict turn order (not-your-turn), paused cascade — but MUST NOT block editing: the LLM chat input stays refinable and frontend-stored pre-send state history (drafts, input versioning) keeps working. The send button goes inactive with a visible reason; the backend rejects with a machine-readable 409 + reason code.

One authoritative seam: `enforceTurnSendGate` (`src/routes/messages/turn-send-gate.ts`) runs in `send-intake.ts` beside the other pre-insert gates; the pure `evaluateTurnSendGate` returns a discriminated union. Pause reuses `checkPaused` (`src/group-chat/turn-selector.ts`); the client reuses the shipped 'Skip turn' control (`src/frontend/alpine/chat-actions/turn-skip.ts`).

## Acceptance Criteria

- [x] Backend rejects send when turn state forbids it (409 + reason), edits/drafts unaffected — `src/routes/messages/turn-send-gate.ts:105` (`chat_paused`), `:117` (`not_your_turn`), `:74` (pending VN decision) and `conflictResponse` at `:229`; wired at `src/routes/messages/send-intake.ts:149` before any insert/side effect. Draft/damage-free paths: the gate is a pure read + 409; `src/frontend/alpine/composer-pre-send.test.ts` "draft persistence keeps working while send is blocked".
- [x] Frontend send button inactive with visible reason; textarea and draft history editable — `src/components/chat/input-area.html:79-80,439-440` binds `:disabled` to `sendBlockedReason` and the title/hint to `sendGateHint`; the reactive getters live at `src/frontend/alpine/composer-pre-send.ts:90-115`. Template + state pinned by the "reactive composer send gate" suite.
- [x] Pending-choice, not-your-turn, and paused states each produce distinct reasons — `TurnSendBlockReason` (`turn-send-gate.ts:21-26`): `pending_choice` / `pending_question`, `not_your_turn`, `chat_paused`; each reason asserted in `src/routes/messages/turn-send-gate.test.ts` + `src/routes/messages/vn-decision-gate.test.ts`.
- [x] Blocked send offers skip as escape hatch (see TASK-turn-skip-gate-interlock) — `HARD_GATE_REASONS` (`src/frontend/alpine/composer-pre-send/send-gate.ts:31-36`) marks paused/pending-choice/not-your-turn as hard gates; the existing hint button calls `suggestTurnSkip()` (`input-area.html:81-86`) and the shipped `skipTurn` action posts `/turn-skip`.
- [x] Tests passing — 76 pass / 0 fail across `turn-send-gate.test.ts`, `vn-decision-gate.test.ts`, `composer-pre-send.test.ts`; `typecheck:backend` + `typecheck:frontend` PASS; gates `size - strict`, `api - doc drift`, `wiring - check`, `fe-be - harmony`, `frontend - template preflight` 5/5 PASS.

## Status Notes

2026-11-29 (backend finisher): implemented the backend verdict + one shared send-pipeline seam, removed the old VN-only gate from `guards.ts`, wired the composer button to the reactive verdict and kept the shipped skip control as the escape hatch. Status stays In Progress until the branch lands; no full `bun run check` was run in this lane (narrow gates only).

**Resolved:** 2026-12-03 plan-only closeout against dev `02e1a2246`. Work landed on dev as `62366c2f1` (rebase of `fc3d4521c`, wave2 finalize 2026-11-30; evidence `.tmp/intercom/FIXED-wave2-finalize-2026-11-30.md:8,20,24`). On-dev code: `src/routes/messages/turn-send-gate.ts` (`evaluateTurnSendGate` / `enforceTurnSendGate`, reasons at `:21-25`), wired at `src/routes/messages/send-intake.ts`; frontend `src/components/chat/input-area.html:79-80,439-440` + `src/frontend/alpine/composer-pre-send.ts:90-115` + `src/frontend/alpine/composer-pre-send/send-gate.ts:31-36`. Tests: `turn-send-gate.test.ts`, `vn-decision-gate.test.ts`, `composer-pre-send.test.ts` — 76 pass / 0 fail; backend+frontend typecheck PASS; 5/5 narrow gates PASS.
