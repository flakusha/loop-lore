<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: lenient JSON healing in ctx_call args validation

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add a normalization step before validation: try `JSON.parse`, on failure attempt bracket/brace repair + trim, then `JSON.stringify`. Hand-rolled ~20 lines; optional `json5` if edge cases grow. Strict validation stays the gate; healing is best-effort and logged.

**Context:**

`ctx_call` validates `args` is an object and serializes via `jsonStringOr`; `rtk_run` validates argv is a string array (`src/harness/external-tools.ts`). No in-place formatting/healing of malformed JSON (multiline strings, trailing commas) happens before forwarding. A model emitting pretty-printed JSON with newlines inside string literals fails args validation today. Keep strict validation as the gate — healing only widens what reaches it, and every healed input is logged so a bad heal is traceable. Prefer hand-rolled repair for the ~20-line scope; reach for `json5`/`jsonc-parser` only if edge cases (comments, unquoted keys) prove real.

**Acceptance Criteria:**

- [ ] Healing runs before validation in `ctx_call` args handling: `JSON.parse` first, repair + trim + re-stringify on failure.
- [ ] Strict validation still rejects what healing cannot fix; healing never bypasses the gate.
- [ ] Healed inputs are logged (best-effort, one line each).
- [ ] Unit tests cover trailing commas, multiline strings, unbalanced brackets, and still-invalid input.
- [ ] No new dependency unless edge cases force `json5` (decision recorded in the ticket).

## Related Files

- `src/harness/external-tools.ts` (`ctx_call` args validation, `jsonStringOr`)
- `src/assistant/commands/external-tools.ts` (chat-side output cap — untouched, noted for scope)

**Related:** `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§3, §7.2), `epic-harness-integration.md` (§6 RTK/lean-ctx seam)
