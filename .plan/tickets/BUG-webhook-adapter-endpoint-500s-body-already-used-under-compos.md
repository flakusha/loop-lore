<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Webhook adapter endpoint 500s Body already used under composed v1 barrel

**Status:** Done
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

POST /api/v1/integrations/webhooks/:adapter returns 500 "Body already used" when routed through the composed v1 barrel (v1Routes from src/routes/v1/index.ts -> standalone-surface/integrations-surface). Cause: integrationsSurface reads raw request.text() for HMAC verification while the composed Elysia parse has already consumed the body. Standalone plugin tests miss it because no parse composition occurs there. A/B-verified pre-existing on dev base f3d4d42d4 (not introduced by the facade slice on epic-agentic-integration). Fix direction: webhook route needs parse:"none" + local body parse, following the documented pattern at src/elysia-app.ts:265-281 (POST /api/v1/assets) or a custom parser. Reproduce: NODE_ENV=test probe posting any body to /api/v1/integrations/webhooks/telegram through the real createApp.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated

## Resolution (2026-12-30 re-verification)

Already fixed on dev. Verified against current source:

- `src/routes/v1/integrations-surface.ts:288-293` — `POST /api/v1/integrations/webhooks/:adapter` declares `parse: "none"`, so the raw `request.text()` HMAC read is not pre-consumed by the composed barrel.
- Regression test `src/routes/v1/integrations-surface.test.ts:305-352` mounts the surface through `createApp` and asserts no 500 (`Body already used`); the 404 result comes from the unwired bridge/secrets.
- Targeted lane verification: `bun test src/routes/v1/integrations-surface.test.ts` passed (part of 55 pass / 0 fail across 4 files).
