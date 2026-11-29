<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Config doctor CLI alias (bun run doctor)

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add bun run doctor alias that prints the setup-state report without a running server. Reuses src/routes/setup/checks.ts setupChecks + src/assistant/commands/doctor.ts renderDoctorReport verbatim (no second renderer, no HTTP dependency). Stable check ids in a stable order; --json prints a JSON envelope; exit 0 when all checks ok, 1 when any check fails, 2 on usage or bootstrap error. Thin bootstrap reuses the server's existing init helpers (config load, lazy DB open) — no duplicated boot logic. No interactive prompts.

Constraints:

- One renderer, one code path — the CLI calls renderDoctorReport; no duplicated rendering.
- Exit contract: 0 all ok / 1 any failing check / 2 usage or bootstrap error.
- Non-interactive; safe to run beside a running server (read-only checks).

**Acceptance Criteria:**

- [x] bun run doctor prints the setup-state report via renderDoctorReport with no running server
- [x] check ids are stable and printed in a stable order
- [x] --json prints a JSON envelope of the checks
- [x] exit 0 when all checks ok, 1 when any check fails, 2 on usage or bootstrap error
- [x] bootstrap reuses the server init helpers (config load, lazy DB open); no duplicated boot logic
- [x] unit tests with injected checks cover: id order, exit codes 0/1/2, JSON shape, renderer reuse
- [x] works on Windows/Linux/macOS (pure Bun APIs)
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

**Context:**

Today the setup-state report only surfaces through the admin-gated
`GET /api/v1/setup/state` endpoint (or the in-app /doctor assistant command),
both of which need a running server — so a misconfigured instance cannot be
diagnosed before the first successful boot.

Constraints:
- One renderer, one code path — the CLI calls `renderDoctorReport`
  (src/assistant/commands/doctor.ts) and `setupChecks`
  (src/routes/setup/checks.ts); no duplicated rendering or probing.
- The thin bootstrap reuses the server init helpers (`loadConfig`, lazy
  `getDatabase`); no duplicated boot logic.
- Exit contract: 0 all ok / 1 any failing check / 2 usage or bootstrap error.

Alternatives considered: an HTTP call to a live server — rejected (defeats the
purpose: no server, no report); a second renderer in the CLI — rejected
(two renderers drift).
