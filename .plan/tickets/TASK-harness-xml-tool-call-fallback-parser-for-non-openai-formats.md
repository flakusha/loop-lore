<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: XML tool-call fallback parser for non-OpenAI formats

**Status:** Not Started
**Priority:** High
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add a provider-agnostic fallback parser in the generation loop that extracts tool calls from `<function_calls>`/`<tool_call>` XML when the provider returns no structured tool calls. In-house regex, ~40 lines, no new dependency. Highest-value gap from the 2026-12-03 tool-call review: models that emit XML tool calls (DeepSeek, some local/Ollama models e.g. qwen) currently yield plain text and the assistant loop sees no tool call.

**Context:**

Shipped providers parse only their native shapes into the shared `ToolCall` type (`src/generation/providers/types.ts`): OpenAI-compatible reads `choice.message.tool_calls` (`src/generation/providers/openai-compatible/core.ts`, streamed deltas by `tc.index`), Anthropic reads `tool_use` blocks (`src/generation/providers/anthropic/stream.ts`). No XML/legacy `function_call` parsing ships anywhere (verified by grep). The provider-native path stays preferred; the fallback fires only when it produced zero calls. Keep the ladder: in-house boundary parsers per provider, one small XML fallback — no multi-format registry until a second non-OpenAI shape ships.

**Acceptance Criteria:**

- [ ] Fallback runs only when the provider-native parse produced zero tool calls for the turn.
- [ ] Extracts `<function_calls>`/`<tool_call>` XML (function name + JSON args) into the shared `ToolCall` shape `{ id, function: { name, arguments } }`.
- [ ] Malformed XML or unparsable args fail closed (no call emitted, plain-text path unchanged), never throws into the stream loop.
- [ ] Unit tests cover DeepSeek-style and qwen-style XML variants plus the native-preferred and malformed-input cases.
- [ ] No new dependency; provider-native behavior byte-identical.

## Related Files

- `src/generation/providers/types.ts` (shared `ToolCall` contract)
- `src/generation/providers/openai-compatible/core.ts`, `src/generation/providers/anthropic/stream.ts` (native parsers — extend, do not duplicate)
- `src/generation/generate-route/tool-execution.ts` (sanitization seam the recovered calls flow through)

**Related:** `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§1, §7.1), `epic-harness-integration.md` (§13 production tool-call posture), `TASK-harness-dsml-tool-call-leakage-recovery-for-deepseek-promote`
