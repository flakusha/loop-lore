<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: CSP allows unsafe-inline and unsafe-eval defeating nonce

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** critical
**Effort:** Medium
**Epic:** epic-security-sandboxing

## Summary

Re-scoped 2027-01-01: the `scriptSrc` half of the original premise is fixed — `packages/core/src/config/sections/headers.ts:16` no longer carries `unsafe-inline`, so the per-request nonce is no longer nullified (regression tests `src/middleware/response-headers.test.ts:103-130`, `src/middleware/csp-shipped-html.test.ts`). Remaining scope: (1) `unsafe-eval` stays in `scriptSrc` (`headers.ts:16`) because Alpine.js uses `Function()`/eval internally (`headers.ts:13-17`); dropping it needs an Alpine CSP-build decision (self-hosted build without eval, or an accepted residual-risk record). (2) `styleSrc` still carries `unsafe-inline` (`headers.ts:17`); tightening it needs an audit of inline `style=` attributes. Tracked in .plan/backlog-archive.md.

## Acceptance Criteria (narrowed 2027-01-01)

- [x] `scriptSrc` no longer contains `unsafe-inline`; per-request nonce stands (landed; `src/middleware/response-headers.test.ts:103-130`)
- [ ] Decide and implement the Alpine `unsafe-eval` path: CSP-safe Alpine build without `Function()`/eval, or a recorded residual-risk acceptance with rationale in this ticket
- [ ] Remove `unsafe-inline` from `styleSrc` after auditing inline style attributes, with CSP regression tests for both directives
- [ ] `bun run check` CSP/header gates green on the landing change
