<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Frontend exposes session token in localStorage

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** critical
**Effort:** Medium
**Epic:** epic-auth-access

## Summary

src/frontend/alpine/transports/server.ts:35 reads localStorage.session_token and sends it in XHR. With CSP unsafe-inline this is trivially exfiltratable via XSS. Fix: move auth to HttpOnly SameSite cookie; never expose token in JS. Tracked in .plan/backlog-archive.md.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Resolution (2027-01-01)

Premise is dead: nothing in `src/` writes `localStorage.session_token`. Browser auth rides the HttpOnly `ll_token` cookie plus the CSRF double-submit header (`src/frontend/fe-fetch.ts:8-11,35`, `src/frontend/alpine/htmx.ts:57-60`), and the server checks bearer then cookie (`src/middleware/auth/token.ts:49,78`). The only `session_token` hits are the two comments explaining that no writer exists (`src/frontend/fe-fetch.ts:11`, `src/frontend/alpine/htmx.ts:58`) and an unrelated OpenWebUI guardrails fixture (`src/integrations/openwebui-import/guardrails.test.ts:289`). No code change needed.
