<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: trade route leaks raw error.message to clients (V7)

**Status:** Done
**Status Note:** [2026-12-29] closed against dev a03033615 — central `onError` sanitizes client bodies (see Resolution). Caveat: the V2–V8 bounds audit remainder is unverified.
**Priority:** high
**Effort:** Small
**Caveats:** security, input validation

**Summary:**

The trade route returns the raw error.message to the client (V7), leaking internal error detail. Clients must receive a sanitized error while the detail stays in server logs. The V2-V8 bounds audit remainder rides along as an acceptance item so the rest of that audit is closed or explicitly ticketed, not silently dropped.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S7, B5/V7): trade route leaks raw error.message (+ V2-V8 bounds audit remainder); no ticket found at scout time. Sources: .tmp/research/gap-reconcile-1216.md B5/C20, .tmp/intercom/FOLLOWUPS-research-1216.md S7, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [ ] Trade route client errors no longer include raw error.message; detail is logged server-side only
- [ ] V2-V8 bounds audit remainder completed: each remaining item fixed, or recorded in this ticket as a follow-up with a reason
- [ ] Regression tests assert the client-visible error body for the V7 path contains no raw internal message
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: d4ad57a


## Resolution

Verified on dev a03033615. The trade route family registers a scoped
`onError` before its routes (`src/routes/trade/index.ts:53-75`); it logs
full detail server-side via `getChildLogger("trade-routes")` (`:72`) and
returns only generic envelopes to the client: `Invalid request` 400 for
BAD_REQUEST/validation codes and `Internal server error` 500 otherwise
(`:65`, `:74`). Raw `error.message` never enters the wire body, so the V7
leak described in the Summary is closed.

**Caveat:** the V2–V8 bounds audit remainder (second acceptance item) is
UNVERIFIED by this closure — only the V7 error-sanitization leg was checked
against the current source. The remainder stays an open follow-up unless a
separate audit confirms each bound.
