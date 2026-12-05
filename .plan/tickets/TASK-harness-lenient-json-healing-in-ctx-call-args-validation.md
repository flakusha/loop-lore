<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: lenient JSON healing in ctx_call args validation

**Status:** In Progress
**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add a normalization step before validation: try `JSON.parse`, on failure attempt bracket/brace repair + trim, then `JSON.stringify`. Hand-rolled ~20 lines; optional `json5` if edge cases grow. Strict validation stays the gate; healing is best-effort and logged.

**Context:**

`ctx_call` validates `args` is an object and serializes via `jsonStringOr`; `rtk_run` validates argv is a string array (`src/harness/external-tools.ts`). No in-place formatting/healing of malformed JSON (multiline strings, trailing commas) happens before forwarding. A model emitting pretty-printed JSON with newlines inside string literals fails args validation today. Keep strict validation as the gate — healing only widens what reaches it, and every healed input is logged so a bad heal is traceable. Prefer hand-rolled repair for the ~20-line scope; reach for `json5`/`jsonc-parser` only if edge cases (comments, unquoted keys) prove real.

**Acceptance Criteria:**

- [x] Healing runs before validation in `ctx_call` args handling: `JSON.parse` first, repair + trim + re-stringify on failure. — `src/generation/generate-route/tool-args-heal.ts:149-161` (`healToolCallArguments`: strict parse first, heal on failure); applied at the shared args-parse seam in `executeToolCalls` (`src/generation/generate-route/tool-execution.ts:202-212`), which is where `ctx_call` args reach their object validation.
- [x] Strict validation still rejects what healing cannot fix; healing never bypasses the gate. — anything still failing `JSON.parse` after repair fails closed (`tool-args-heal.ts:173-191`, `healMalformedToolArgs`); mixed-up closers return `null` instead of being rewritten (`tool-args-heal.ts:67-128`); valid JSON that is not an object (array/null) is not healed.
- [x] Healed inputs are logged (best-effort, one line each). — `tool-execution.ts:203-208` one `log()?.warn` line per healed call.
- [x] Unit tests cover trailing commas, multiline strings, unbalanced brackets, and still-invalid input. — `src/generation/generate-route/tool-args-heal.test.ts` (fences, trailing commas, single/smart quotes, raw newlines, missing/stray closers, garbage fail-closed, mixed-closer fail-closed, byte-for-byte valid pass-through, idempotence).
- [x] No new dependency; hand-rolled repair only (decision recorded).

## Related Files

- `src/harness/external-tools.ts` (`ctx_call` args validation, `jsonStringOr`)
- `src/assistant/commands/external-tools.ts` (chat-side output cap — untouched, noted for scope)

**Related:** `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§3, §7.2), `epic-harness-integration.md` (§6 RTK/lean-ctx seam)

**Implementation note (this worktree):**

Healing lives in `src/generation/generate-route/tool-args-heal.ts` (pure, typed, no new dependency) and is applied at the shared tool-call args-parse seam in `executeToolCalls` — the point where the provider's `arguments` string becomes the params object that `ctx_call` then validates. The shapes healed are exactly: fenced ```json blocks, trailing commas, single quotes, smart quotes, raw newlines inside string literals, missing closers, and stray trailing closers. Everything else fails closed. Targeted tests run 2026-12-03 after the quote/closer repair fix: `bun test --isolate src/generation/generate-route/tool-args-heal.test.ts src/generation/generate-route/tool-execution.test.ts` — 43 pass / 0 fail. Full `bun run check` remains a landing gate.
