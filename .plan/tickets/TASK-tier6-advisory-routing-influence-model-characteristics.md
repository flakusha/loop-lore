<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add tier-6 advisory routing influence from model characteristics (shadow-gated)

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-model-rankings-history.md

**Summary:**

Define and wire a shadow-gated tier-6 advisory routing influence that can prefer better-characterized candidates only as a soft tie-break within already-admissible candidates. Default off; never bypass hard gates.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

After P2 observations and P4 characteristics exist, autoroute still cannot use them. Promotions defines P6 as "0-shot pre-run analyzer + characteristic tie-break" with shadow->recommend->gated influence; this ticket captures the routing-consumption half only, explicitly as tier-6 advisory. It must not start before characteristics exist and must not bypass hard gates.

**Evidence (file:line):**

- P4/P6 promotion candidates: `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` §2 P4/P6 and §3 precedence contract (tier 6 "New characteristic advisory influence", unknown/low-confidence = no-op; never bypass 0-5).
- Current selector order is deterministic admission then cost/quality (`src/integrations/harness/profile-selector.ts:265-273,283-301`); generation router is static strategy/rules (`src/generation/routing/router.ts:110-206`, `:221-225`).
- `resolveModelRole` already has scenario ranking source but no characteristic signal (`src/admin/model-roles.ts:185-224`).
- Hard gates that must remain above: ToS/probe/capability/ledger/breaker, explicit model pin `model_not_allowed` (`profile-selector.ts:253-297`), injection/role checks in harness dispatch (see `.tmp/research/dispatch-autorouting-model-provider-surface-2026-12-04.md` §1).
- Grading confidence/labeling rules: missing != zero; unknown stays unknown (`src/models/reaction-score.ts`, `src/models/rankings.ts:55-90`).


git issue: a358bf5

**Proposed change (minimal):**

- Add a pure "characteristic advisor" input (read-only) that returns a bounded score/penalty/reason for a candidate given scenario/task/context band. No provider calls.
- Harness selector: apply advisory only after candidates pass tier-0 gates and existing tier ordering/cost/quality sort as a final tie-break/soft penalty; never remove an admitted safe candidate except existing gates.
- Generation role/routing: only as tie-break within already-eligible routed candidates / role candidates; never override explicit provider/model pin or DB config role selection.
- Feature flag/config gate default off; shadow mode logs/reports "would prefer" decisions before influencing order.
- Define confidence threshold and minimum-sample floor (reuse ranking/reaction floor conventions) below which influence is no-op.

**Files likely touched:**

- `src/models/characteristics.ts` / `src/models/characteristic-advisor.ts` (new pure module)
- `src/integrations/harness/profile-selector.ts` (advisory tie-break after existing gates)
- `src/generation/routing/router.ts` or a narrow wrapper (only if generation path consumes same signal)
- `src/admin/model-roles.ts` / `src/generation/generate-route/resolve-options.ts` (only for explicit contract docs/tests; avoid behavior change in v1)
- targeted tests for selector/router/advisor
- config/schema only if an explicit gate key is added

**Acceptance Criteria:**

- [ ] With flag off or no characteristic data, candidate order is byte-for-byte/equivalent to current behavior.
- [ ] Unknown/low-confidence/missing characteristic => no-op (no reorder, no penalty, no exclusion).
- [ ] Hard gates remain above tier 6: explicit pin, ToS ack, probe health, capability, ledger, breaker, role/injection isolation, DB>config>ranking>default precedence.
- [ ] Advisory can only reorder within already-admissible candidates (tie-break/soft penalty) and emits structured reason/evidence refs for admin/debug.
- [ ] No background daemon/model call; reads are bounded/cached and keyed by scenario/task/context band.

**Verification:**

- Unit tests: unknown confidence => unchanged order; high-confidence characteristic breaks tie only among safe candidates.
- Regression tests: explicit model pin still wins / returns `model_not_allowed` as before; ToS/capability/ledger/breaker denials unchanged.
- Shadow-mode test proves "would prefer" record without order mutation.

**Risks / anti-goals:**

- Risk: feedback loop demotes good harness models from roleplay/chat evidence. Mitigation: per-scenario/surface keying and confidence/sample floor.
- Risk: hidden precedence inversion. Mitigation: explicit contract tests for tier 0-2 above tier 6.
- Anti-goal: no autonomous reconfiguration; no bypass of safety gates; no always-on grading daemon.

**Dependencies:**

- Depends on `TASK-shadow-grading-runs-model-characteristics-schema.md` and `TASK-shadow-post-hoc-grading-session-observations.md` (P4 shadow data).
- Depends on `TASK-reconcile-grading-observations-shadow-read-api.md` / T2 quality for trustworthy inputs.
- Should land after or share contract with `TASK-zero-shot-pre-run-routing-analyzer-gated-off.md`.

**Default-off / kill-switch / privacy:**

Default off behind explicit config flag; master grading kill-switch (P1) must also disable any characteristic refresh feeding this path. No raw prompt/content in advisor inputs; aggregate characteristics only.

**Caveats:** TOCTOU: characteristics may be stale; advisory is soft and gated. Security: aggregate-only inputs. Authorization: admin-configured gate only. Parallelism: pure/read-only advisor. Partial failure: advisor error => no-op, preserve existing order. Rollback: disable flag. Stale state: rubric/window versioned. Data races: none if pure. Idempotency: same inputs => same advice. Observability: "would prefer" reason/evidence refs.

**Do not build:**

No autonomous reconfiguration, no bypass of safety gates, no always-on grading daemon, no per-user hidden routing.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap2-and-fixups-2026-12-05.md` (6)
- `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` (P4/P6)
- `.tmp/research/model-provider-grading-session-autorouting-2026-12-04.md`
