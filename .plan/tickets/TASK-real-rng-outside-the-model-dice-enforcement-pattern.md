<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Real RNG outside the model (dice-enforcement pattern)

**Status:** In Progress
**Status Notes:** 2026-11-29 premise correction (lane nc-dice-roll): `/roll` and `/dice` already exist on dev (`src/assistant/commands/dice.ts`, registered) and their `systemMessage` IS persisted as `MessageRole.System`/`content_type Text` (`src/routes/messages/command-context.ts:38-83`) — prompt history includes System rows demoted into escaped `<system_event>` user entries (`src/assistant/prompt/sections/chat-history.ts:65-101`), so rolls already reach the model; the "show-only" premise is stale on loop-lore (it describes the upstream SillyTavern wand menu). This lane closes the remaining gaps: injectable RNG seam (`RollOptions.rng`, deterministic tests), DICE_EXTENDED `adv`/`dis` (two sets, keep higher/lower total) and `x` (explode, capped at 2×count extra rolls) flags that the command previously ignored, a regression test pinning that a roll result reaches assembled prompt history, and file header documentation of the reach contract. Function-tool route and {{roll}}/{{pick}} prompt-build macros remain out of scope (per ticket: off-default, separate phase).
**Priority:** high
**Effort:** Medium
**Epic:** epic-mechanics-governance
**Tags:** rng, dice, research-gap
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

ST Dice extension lesson (research 01/02/04): wand-menu rolls are show-only, never reach the AI. Portable pattern: roll at prompt-build ({{roll}}/{{pick}} macros in core-macros.js, droll.validate/roll, pre-send substitution), function-tool route (off default, chat-completion only, recursion cap 5). Nothing binds the model — enforcement lives outside it. Loop-lore home: math-resolution/math-economy epics + /roll command. Research: .tmp/research/ai-cheat/01-outside-takes.md gap 1, 02-followup-takes.md section 2, 04-code-internals.md dice section. Merged from dupe TASK-external-rng-rolls-visible-in-prompts (083258f, closed): extend src/regex/dice.ts DICE_SIMPLE as the roll helper, inject result into prompt context + render in chat (never wand-only).

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete — `/roll` `/dice` verified shipped and reachable by the model (premise corrected, see Status Notes); this lane adds the rng seam, adv/dis/x flags, and the reach regression test
- [x] Tests passing — 32 pass / 0 fail across `dice.test.ts` + `chat-history.test.ts` (incl. the dice-reaches-prompt regression)
- [x] Documentation updated — `src/assistant/commands/dice.ts` header documents the notation set and the `<system_event>` reach contract; CHANGELOG Unreleased bullet added
