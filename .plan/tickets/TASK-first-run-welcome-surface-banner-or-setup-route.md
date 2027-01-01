<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: First-run welcome surface (banner or /setup route)

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Dismissible first-run welcome on main chat view when GET /api/v1/setup/state reports ok:false, linking to provider wizard + /doctor; auto-dismiss once ok:true; manual dismiss persisted in system_config (instance-wide). Alternative: dedicated /setup route with redirect-on-first-boot for headless/agent deploys. Operator to pick approach. Under epic-first-run-auto-setup / epic-provider-connection-wizard.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

**Resolution (2026-12-13, intercom-sweep lane):** the banner as shipped could never auto-dismiss — it tested a top-level `ok` the `/api/v1/setup/state` response never carried (`{checks}` only, `src/routes/setup/routes.ts`), so `setupOk` stayed false even with every check passing. Readiness now derives from `checks[].ok` via `setupStateOk` (`src/frontend/alpine/setup-banner.ts`, registered next to `safeResponseJson` in `htmx.ts`); malformed/empty payloads still show the banner and a failed fetch still hides it. Premise corrections: there is no `ok:true` field (all-checks-pass is the ready state), and manual dismissal persists in browser `localStorage` (`ll-setup-banner-dismissed`), not `system_config` — per-browser dismissal accepted as-is rather than expanded in this lane. Evidence: `setup-banner.test.ts` 5/5, setup-route suite green, frontend typecheck + eslint + dprint clean (backend typecheck red only on the pre-existing excluded `src/elysia-app.ts` scheduler cascade).
