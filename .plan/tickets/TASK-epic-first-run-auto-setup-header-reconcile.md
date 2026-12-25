<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: epic-first-run-auto-setup header/premises reconcile (XS bookkeeping)

**Status:** Done
**Resolution:** Readiness claim CONFIRMED in substance, epic citations corrected (see Verification below). Verified 2026-12-20 in tree/next-wave-1220d (Lane C): `src/server/start.ts:565-567` opens the traffic gate (`ready = true; setStartupReady();`), then `src/server/start.ts:582-591` dynamically imports `setupChecks`/`buildBootReadinessSummary`/`getLastFirstBootPromotion` (`:583-585`) and logs the one-line summary once (`:586-588`), with fallback `setup readiness: unknown (checks unavailable)` on throw (`:589-591`); builder `src/server/boot-readiness.ts:26-34` emits `setup readiness: ready …` / `degraded (off: …)`. No literal `ready=true` log field exists — "at `ready=true`" means after the ready transition (and after the stdio-proxy start at `src/server/start.ts:573-575`). Epic header/summary citations corrected to match; no behavior change, no new setup features.
**Priority:** low
**Effort:** Small
**Caveats:** stale state, observability

**Summary:**

XS bookkeeping: reconcile the stale header/premises of
`.plan/epics/epic-first-run-auto-setup.md` against shipped code. The epic's
boot-readiness line is unverified and must be verified before any premise
text that depends on it is rewritten.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 6:
"[NEEDS-FILING] epic-first-run-auto-setup stale header/premises (XS
bookkeeping; boot-readiness line unverified) — R section 10." Evidence in
.tmp/intercom/FOLLOWUPS-research-1216.md section 10. Related shipped work to
check against: TASK-boot-readiness-summary-off-capabilities-log-line-at-ready-tr.md
(Done) and the readiness emission in src/server/start.ts; epic header drift of
the same family is noted in TASK-epic-release-1-0-0.md. Bookkeeping only: no
behavior change.

**Verification (2026-12-20, Lane C, read-only against `src/server/start.ts`):**

- Traffic gate opens at `src/server/start.ts:565-567` (`ready = true; setStartupReady();`).
- Readiness summary then fires once at `src/server/start.ts:582-591`: dynamic imports (`:583-585`), `serverLogger.info(buildBootReadinessSummary(...))` (`:586-588`), fallback `setup readiness: unknown (checks unavailable)` on throw (`:589-591`). The stdio-proxy listener (`:573-575`) starts between the gate and the log, so "at `ready=true`" means after the ready transition, not literally at it; there is no `ready=true` log field.
- Builder: `src/server/boot-readiness.ts:26-34` (`setup readiness: ready …` / `degraded (off: …)`; ids+ok only, per its header `:4-12`). Tests: `src/server/boot-readiness.test.ts`.
- Epic citations corrected to match: `first-boot.ts:54-55` → `:56-57`; `start.ts:559-562` → `:565-567` + `:582-591`; Summary `package.json:11-12` → `:15-17`, `src/config/load/pii-safety.ts:16-22` → `packages/core/src/config/load/pii-safety.ts:15-22`, `load.ts:158` → `packages/core/src/config/load/load.ts:201` (`src/config/load/*` are now one-line core shims). Verified unchanged: `src/routes/setup/routes.ts:36` GET `/setup/state`, `package.json:22` `init` script.

**Acceptance Criteria:**


git issue: e8594e8

- [x] AC1 (verify-first): the epic's boot-readiness line is verified against
  code — does the ready=true readiness summary line exist and fire as the
  epic claims? Evidence (file:line) recorded in this ticket either way
- [x] Stale header/premises corrected to match verified code state; every
  changed claim cites its code evidence
- [x] If AC1 finds the readiness line missing or different, the epic text says
  so explicitly instead of repeating the unverified claim
- [x] No scope creep: epic bookkeeping only, no new setup features filed here
- [x] Implementation complete
- [x] Tests passing (scoped: diff-scoped `md - lint` gate construction per `scripts/check/parallel/gates-scope.mjs:139` — `bunx markdownlint-cli2` on the two touched files, 0 issues; no code changed, full suite not run per lane scope)
- [x] Documentation updated