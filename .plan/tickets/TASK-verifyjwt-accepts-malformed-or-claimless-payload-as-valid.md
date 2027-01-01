<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: verifyJwt accepts malformed or claimless payload as valid

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** critical
**Effort:** Medium
**Epic:** epic-auth-access

## Summary

Archived premise is already fixed on live dev: `verifyJwt` rejects malformed payloads instead of falling back to `{}` and asserts `exp`/`sub`/`sid`/`role` before returning `valid: true`. This lane closes the remaining deterministic-test gaps (claimless `{}`, missing `role`, wrong and empty claim types, non-finite `exp`) and records caller-impact proof. Tracked in .plan/backlog-archive.md.

## Acceptance Criteria

- [x] Parse failure returns `{ valid: false, error: "Invalid payload" }` — `src/auth/jwt.ts:226-236`; regression `src/auth/jwt.test.ts:126-142`.
- [x] `sub`, `sid`, `role` must be non-empty strings before `valid: true` — `src/auth/jwt.ts:240-247`; missing `sub`/`sid` tests `src/auth/jwt.test.ts:144-174`, adding missing `role`, claimless, wrong-type and empty-string cases in this branch.
- [x] `exp` must be a finite number greater than now — `src/auth/jwt.ts:256-268`; missing/string/past-exp tests `src/auth/jwt.test.ts:176-221`, adding an `1e999` (Infinity) case in this branch.
- [x] Signature verification, JOSE header assertion and issuer behavior unchanged (`verifyJwt` has no `aud` check today) — `src/auth/jwt.ts:201-224,249-254`; tests `src/auth/jwt.test.ts:69-123,318-363,414-485` (post-insertion line numbers).
- [x] Callers reviewed — `src/middleware/auth/authenticate.ts:66-70,72-138`, `src/middleware/auth/token.ts:154-172`, `src/routes/auth/verify.test.ts:118-125`, `src/routes/sessions.test.ts:473-475`; all use real issued claims, none rely on claimless acceptance.
- [x] Fully valid token coverage — `src/auth/jwt.test.ts:70-81`; new tests are deterministic (fixed secrets, future `exp`, raw signed payloads).
- [ ] Full `bun run check`, coverage and e2e deferred to the finalizer; dev finalize pending (this branch carries the extra tests).

## Resolution (2027-01-01)

Re-verified on the current tree; the archived premise is dead and the remaining regression tests are present.

- `verifyJwt` enforces token format, HMAC signature, JOSE header (`HS256`/`JWT`), payload object shape, non-empty string `sub`/`role`/`sid`, optional issuer, and finite future `exp` in `src/auth/jwt.ts:173-255` (`Invalid token format` :175-177, signature :181-196, header :198-209, payload :211-221, claims :225-232, issuer :234-239, exp :241-253).
- Regression tests cover malformed/array/claimless payloads, missing `sub`/`sid`/`role`, wrong-type and empty-string claims, `exp` missing/string/past/non-finite, forged headers and issuer mode in `src/auth/jwt.test.ts:125-302,321-449`.
- Callers (`src/middleware/auth/authenticate.ts`, `src/middleware/auth/token.ts`) rely only on real issued claims.
