<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: DSML tool-call leakage recovery for DeepSeek (promote recovered blocks)

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

DeepSeek V4 emits DSML tool-call markup (4 wire variants) that leaks into `content`/`reasoning_content` as plain text — a silent no-op. Implement opt-in recover → rewrite `finish_reason` → `tool_calls` path (pi-tool-repair style): stream-aware buffering, string-aware arg building, code-fence guard, 4 wire variants + U+FF5C/ASCII-pipe transcoding, DOTALL parameter matching. Applies to DeepSeek-class models including v4.1-flash via class fallback.

**Context:**

This is the DeepSeek-specific sibling of the generic XML fallback (`TASK-harness-xml-tool-call-fallback-parser-for-non-openai-formats`): where the generic ticket covers `<function_calls>`/`<tool_call>` shapes for any provider, that ticket is built first and this one reuses its fail-closed contract; this ticket covers DSML's own wire variants (4 shapes plus fullwidth/ASCII pipe transcoding) on the DeepSeek model class. Recovery must be stream-aware (partial markup across deltas), string-aware when building args (no breaking JSON string literals), and fenced-code aware (markup inside code fences is content, not calls). Well-formed recovered blocks get promoted to `tool_calls` with a rewritten `finish_reason`; anything else stays plain text — fail closed, same contract as the generic fallback. Research: `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§1) plus the operator-local `~/tmp/dsml-leakage-report.md`.

**Acceptance Criteria:**

- [ ] Recovery scoped to the DeepSeek model class (incl. v4.1-flash via class fallback); other providers untouched.
- [ ] All 4 DSML wire variants recovered, including U+FF5C/ASCII-pipe transcoding and DOTALL parameter matching.
- [ ] Stream-aware buffering across deltas; code-fenced markup never promoted.
- [ ] Promoted blocks land in the shared `ToolCall` shape with rewritten `finish_reason`; unrecoverable text stays plain text (fail closed).
- [ ] Unit tests per variant + streaming splits + fence guard + fallback-class coverage.

## Related Files

- `src/generation/providers/openai-compatible/core.ts` (DeepSeek rides the OpenAI-compatible path — recovery seam lives here or beside it, not in the generic fallback)
- `src/generation/providers/types.ts` (shared `ToolCall` contract)
- `src/generation/generate-route/tool-execution.ts` (sanitization seam)

**Related:** `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§1), `TASK-harness-xml-tool-call-fallback-parser-for-non-openai-formats` (generic sibling — build that first, reuse its fail-closed contract), `epic-harness-integration.md`
