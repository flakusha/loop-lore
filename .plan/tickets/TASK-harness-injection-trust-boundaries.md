<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness injection trust boundaries

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-security-sandboxing
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Close the remaining untrusted-text-to-system paths from the 2026-11-26 audit: actor.system_prompt authored by create_character/import (system.ts), promoted assistant-role memories widened to assistant scope/shared privacy (memory-promotion.ts, provision.ts), raw world text in /adapt aux prompts, and harness-user prompts forwarded by dispatch without checkPromptInjection. Keep inference-authored and harness-user sources distinct; add wrap-tag/scope assertions.

**Context:**

Why: the 2026-11-26 audit left untrusted-text-to-system paths open — model-authored `actor.system_prompt` stamps were recognized only via a single magic value (`assistant-wizard`), promoted assistant-role memories had no marking assertion, and the harness dispatch forwarded user prompts without an injection scan.

Constraints: reject/fail-closed at trust boundaries; no schema changes; the aux-LLM confirm is unavailable at the dispatch seam, so the gate is the deterministic scan at the block score. Alternative considered — checking in `src/assistant/commands/harness-turn.ts` — rejected because `dispatchHarnessTurn` is free of the reserved set and is the single funnel all harness callers pass through.

**Current State:**

| Path | Before | Now |
| --- | --- | --- |
| `actor.system_prompt` trust | `import_spec !== "assistant-wizard"` (`sections/system.ts:107`) | `actorPromptProvenance` maps the full `import_spec` vocabulary; `assistant-wizard` AND `llm-generated` render wrapped, operator/import-format stamps stay verbatim |
| Promoted assistant memories | scope/privacy written but unasserted (`chat/memory-promotion.ts`) | `assertAssistantScopeMarking` (`memory/provision.ts`) called at the promotion boundary; drift throws |
| Harness-user prompts | forwarded unscanned (`integrations/harness/dispatch.ts`) | deterministic `detectInjectionSignals` refuses at `PROMPT_INJECTION_BLOCK_SCAN_SCORE` with code `prompt_injection_blocked` |
| `/adapt` aux prompts | raw world text | NOT owned here — `src/assistant/commands/adapt.ts` belongs to another lane |

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing (`bun test` targeted across the five touched suites + `src/chat/` two-step flow suite: 1002 pass / 11 skip / 0 fail)
- [x] Documentation updated (this ticket + one CHANGELOG bullet)
- [x] Imported/model-authored system_prompt provenance is distinct and asserted (`actorPromptProvenance` + tests)
- [x] Promoted assistant-role memories keep assistant-scope marking, asserted in provision (`assertAssistantScopeMarking` + tests)
- [x] Harness-user prompt boundary runs `checkPromptInjection`'s deterministic step (`detectInjectionSignals` at the dispatch funnel — NOT the command layer fallback; the dispatch file is outside the reserved set)
- [x] Existing two-step flow tests stay green

## Status Notes

- The dispatch gate uses the deterministic scan only: `detectInjectionSignals(prompt) >= PROMPT_INJECTION_BLOCK_SCAN_SCORE` (5) refuses; lower scores pass. Single high-weight vectors below 5 are not refused — fail-closed is bounded by the exported threshold, not re-guessed.
- Provenance vocabulary: operator = raw/template/manual/{}; inference = assistant-wizard/llm-generated; everything else = imported (card-format ids written by `routes/import/actor.ts`).
- Verification was TARGETED ONLY (wave rule): `bun test` on the touched suites + `src/chat/`; `bunx eslint`/`bunx dprint` clean on changed files; one `bun run typecheck:backend` at wave end.
- Review (2026-11-29, flake-federation-peer-save): a reported scan-window gap — "signals past the 4000-char `MAX_INJECTION_INPUT_CHARS` bound are invisible" — does NOT exist: `detectInjectionSignals` tests the FULL prompt (prompt-injection.ts:131-147, no truncation); the 4000-char bound only truncates the aux-LLM confirm input (prompt-injection.ts:167), which is its intended scope. Signal regexes use bounded quantifiers (`[^.!?]{0,40}`), linear in input length — no catastrophic backtracking, so full-width scanning is safe. Regression tests pin this: a multi-vector fixture past 4000 chars scores ≥ the block score and `dispatchHarnessTurn` refuses it (`dispatch.test.ts`, `prompt-injection.test.ts`).
- The memory-promotion marking assertion was made non-vacuous: it now reads the STORED row back by id after insert and asserts the stored scope/privacy (a trigger/concurrent-writer drift throws); a test simulates drift via a Kysely result plugin.

**Related:**

- `.tmp/research/next-cut-candidates-2026-11-29c.md` candidate 2
- `src/assistant/prompt/sections/system.test.ts` (wrap-tag/scope assertion convention)
- `src/validation/prompt-injection.ts` (classifier seam)
