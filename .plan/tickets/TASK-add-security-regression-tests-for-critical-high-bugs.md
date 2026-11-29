<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add security regression tests for CRITICAL/HIGH bugs

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** In Progress
**Status Note:** Auth sub-lane landed worktree-only (evidence `.tmp/intercom/FIXED-nc-security-regression-auth-2026-11-29.md`): `src/middleware/auth/db-role-authority.test.ts` pins DB-authoritative role and session-bound identity (6 tests). The ticket's original items 1 (/me forged token 401) and 2 (verifyJwt exp/payload claims) already have regression tests on dev — `src/routes/auth/session.test.ts` handleMe forged-cookie describe and `src/auth/jwt.test.ts` payload-hardening + JOSE-header + issuer describes, landed via 9570fff88. Remaining sub-lanes: CSP 0ce5784, NSFW gate f0683a8/5232abe, ReDoS 5c73739/1330c1f, asset path-traversal (item 5).
**Priority:** high
**Effort:** Medium
**Epic:** epic-testing-qa

## Summary

Meta-review found NO regression tests for the CRITICAL bugs: /me forged token (e16fb61), verifyJwt missing/past exp + empty payload (b87cc89), CSP_DEFAULTS scriptSrc unsafe-inline/unsafe-eval (0ce5784), story/GM NSFW gate (f0683a8/5232abe), ReDoS lore key + transform pattern (5c73739/1330c1f). Partial for settings mass-assign, telemetry userId, logger censor, RBAC. Add first: (1) /me forged unsigned token returns 401; (2) verifyJwt rejects missing/past exp and empty payload; (3) CSP_DEFAULTS.scriptSrc excludes unsafe-inline/unsafe-eval; (4) story/GM gen blocked when NSFW disallowed; (5) asset upload path-traversal contained. Tracked in .plan/backlog-archive.md.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
