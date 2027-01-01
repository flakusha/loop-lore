<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: XML tool-call fallback parser for non-OpenAI formats

**Status:** Done
**Priority:** High
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add a provider-agnostic fallback parser in the generation loop that extracts tool calls from `<function_calls>`/`<tool_call>` XML when the provider returns no structured tool calls. In-house regex, ~40 lines, no new dependency. Highest-value gap from the 2026-12-03 tool-call review: models that emit XML tool calls (DeepSeek, some local/Ollama models e.g. qwen) currently yield plain text and the assistant loop sees no tool call.

**Context:**

Shipped providers parse only their native shapes into the shared `ToolCall` type (`src/generation/providers/types.ts`): OpenAI-compatible reads `choice.message.tool_calls` (`src/generation/providers/openai-compatible/core.ts`, streamed deltas by `tc.index`), Anthropic reads `tool_use` blocks (`src/generation/providers/anthropic/stream.ts`). No XML/legacy `function_call` parsing ships anywhere (verified by grep). The provider-native path stays preferred; the fallback fires only when it produced zero calls. Keep the ladder: in-house boundary parsers per provider, one small XML fallback — no multi-format registry until a second non-OpenAI shape ships.

**Acceptance Criteria:**

- [x] Fallback runs only when the provider-native parse produced zero tool calls for the turn. — `recoverXmlToolCalls` returns the response unchanged when `toolCalls` is truthy (`src/generation/providers/xml-tool-call-fallback.ts:92-94`); wired at the zero-native-calls seam of both tool loops (`src/generation/generate-route/non-stream.ts:83-87`, `src/generation/generate-route/stream-to-client.ts:162-166`).
- [x] Extracts `<function_calls>`/`<tool_call>` XML (function name + JSON args) into the shared `ToolCall` shape `{ id, function: { name, arguments } }`. — `parseXmlToolCalls` (`src/generation/providers/xml-tool-call-fallback.ts:50`) handles `<tool_call>{JSON}</tool_call>`, qwen `<tool_call><function=…>` XML, and legacy `<function_calls><invoke name="…">` XML.
- [x] Malformed XML or unparsable args fail closed (no call emitted, plain-text path unchanged), never throws into the stream loop. — discriminated `XmlToolCallParseResult` (`no-xml`/`malformed`/`unparsable-args`); recovery returns the byte-identical response on failure (`recoverXmlToolCalls`, cancelled responses never rewritten).
- [x] Unit tests cover DeepSeek-style and qwen-style XML variants plus the native-preferred and malformed-input cases. — 15 behavioural tests in `src/generation/providers/xml-tool-call-fallback.test.ts` (all pass); the touched tool-loop suites pass under `npm_lifecycle_event=test:unit bun test --isolate` (51 pass / 0 fail across 4 files).
- [x] No new dependency; provider-native behavior byte-identical. — in-house regex only; native path returns `response` by identity (native-preferred test asserts reference equality).

**Status note (2026-12-03):** implemented on worktree branch `harness-xml-fallback-1203`; full `bun run check` not run in this lane (targeted verification only), so the ticket stays In Progress until the landing run.

## Related Files

- `src/generation/providers/types.ts` (shared `ToolCall` contract)
- `src/generation/providers/openai-compatible/core.ts`, `src/generation/providers/anthropic/stream.ts` (native parsers — extend, do not duplicate)
- `src/generation/generate-route/tool-execution.ts` (sanitization seam the recovered calls flow through)

**Related:** `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§1, §7.1), `epic-harness-integration.md` (§13 production tool-call posture), `TASK-harness-dsml-tool-call-leakage-recovery-for-deepseek-promote`

## Resolution (2027-01-01)

All AC re-verified on the current tree.

- `parseXmlToolCalls` (`src/generation/providers/xml-tool-call-fallback.ts:53-89`) parses `<tool_call>{JSON}</tool_call>` (:57-63), legacy `<function_calls><invoke ...>` (:65-69, parameters :141-149) and qwen `<function=...>` XML (:71-74), emitting shared `ToolCall` objects with deterministic ids through `makeCall` (:131-138: `{ id, type: "function", function: { name, arguments } }`).
- Fails closed: malformed or unparsable input returns `{ ok: false, reason: "malformed" | "unparsable-args" }` (:76-86); `recoverXmlToolCalls` returns the original response by identity when native `toolCalls` exist (:100-102), when the response was cancelled (:104-106), or when parsing fails (:108-113); neither function throws (JSDoc `:51,97`).
- Wired at the zero-native-calls seam in both loops: `src/generation/generate-route/non-stream.ts:87` and `src/generation/generate-route/stream-to-client.ts:225` (imports `:34` / `:31`); streamed prose strips recovered XML via `stripXmlToolCalls` (:123-129).
- Test suite: `src/generation/providers/xml-tool-call-fallback.test.ts` covers DeepSeek/qwen/legacy XML variants, native-preferred reference equality, cancellation, and malformed/unparsable-input fail-closed cases.
