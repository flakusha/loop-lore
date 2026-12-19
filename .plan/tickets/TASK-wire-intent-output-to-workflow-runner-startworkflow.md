<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Wire intent output to workflow-runner.startWorkflow

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-workflow-engine
**Tags:** assistant, workflow, intent

**Summary:** classifyIntent (src/generation/auto-gen/classify-intent.ts) and regex INTENT_PATTERNS (src/regex/intent.ts) produce intent+target but no caller routes to startWorkflow (src/assistant/workflow-runner.ts) — only workflow-session.ts calls it. Entity-generation YAML templates (configs/templates/workflows/entities.yaml) are dead dispatch.

**Context:** The workflow engine (runner, routing, session store, YAML loader) is shipped but unreachable from intent classification; wiring one call unlocks all entity-generation workflows. Verified 2026-09-26: only workflow-session.ts imports startWorkflow; classifyIntent has no workflow-routing import.

**Acceptance Criteria:**

- [x] /create char via intent starts a workflow run; unmatched intents unchanged (test).
- [ ] `bun run check` green. *(left to the finalize gate)*

## Status Notes

### HEAD re-verification (2026-11-29, dev 9570fff88)

| Ticket claim | Evidence at HEAD | Verdict |
| --- | --- | --- |
| Only workflow-session.ts imports startWorkflow | `startWorkflow` is called only via `startSession` (`src/assistant/workflow-session.ts:24`), but `startSession` now has four callers: the `/workflow` command, harness verbs (`src/assistant/commands/harness-verbs.ts:141`), entity-spec handoff (`src/assistant/entity-spec/handoff.ts:124`), and the message-command workflow fallback (`src/routes/messages/command.ts:73`) | drift — premise stale |
| Intent output never routes to startWorkflow | `matchWorkflowIntent` (`src/assistant/workflow-routing.ts:94`) matches messages against the `INTENT_PATTERNS` taxonomy (`src/regex/intent.ts`); `runWorkflowFallback` (`src/routes/messages/command.ts:68-80`) starts + persists a run for trigger or intent matches | drift — wiring shipped |
| entities.yaml is dead dispatch | The templates loader discovers `configs/templates/workflows/*.yaml` (`packages/core/src/config/templates-loader/discovery.ts:87-94`); the `entity-character` workflow it defines is exercised end-to-end by `src/routes/messages/command.test.ts:247` ("keeps make a character on the entity-spec workflow path") and `src/assistant/entity-spec/handoff.test.ts` | drift — template is live |
| AC: intent starts a workflow run / unmatched unchanged | Both covered by tests on HEAD: `command.test.ts` (workflow-preview start + persistence) and `workflow-routing.test.ts:69-96` (unmatched/prose/non-generate intents never match) | holds |

### Resolution

No production change required — the AC is already met on dev. This commit only records the re-verification.
`classifyIntent` (AUX model) remains a separate short-reply heuristic and was never part of the regex intent-routing contract.
