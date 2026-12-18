<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add 0-shot no-execution pre-run routing analyzer (gated off)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history.md

**Summary:**

Add a pure, no-provider-execution pre-run analyzer that explains which model/harness candidate would be selected and why. Admin/debug-only and gated off by default.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Operators need a safe way to inspect "which candidate would be picked and why" before enabling any characteristic-driven autoroute. Promotions defines a 0-shot pre-run as no-provider-execution candidate ranking. There is no such analyzer today; routing decisions are buried in selector/router code paths.

**Evidence (file:line):**

- P6 promotion candidate: `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` §2 P6 ("pure analyzer first, flagged influence second; no provider execution in the analyzer").
- Pre-run definition: `.tmp/research/model-provider-grading-session-autorouting-2026-12-04.md` §3/§5 (0-shot classifies task/surface/context/capabilities -> reads catalog -> ranks candidates; unknown/low-confidence fail-closed).
- Existing inputs are static/observable: task signal (`src/generation/routing/task-signal.ts:28-93`), router (`src/generation/routing/router.ts:110-206`), selector (`src/integrations/harness/profile-selector.ts:173-344`), role resolution (`src/admin/model-roles.ts:185-224`), rankings (`src/models/rankings.ts:115-136`).
- Current absence: no "analysis-only pre-run" mode surfaced (gap/promotions docs).

**Proposed change (minimal):**

git issue: a2edad8


- Add a pure function/module (e.g. `src/generation/routing/pre-run-analyzer.ts` or `src/models/pre-run-analyzer.ts`) that accepts a normalized request (surface, task type/signal, required capabilities, context estimate, explicit pin, scenario) and returns ranked admissible candidates with reason codes: hard-gate excluded reasons, tier/score, characteristic advisory (if present), and "unknown => no-op" markers.
- No provider calls, no queue dispatch, no adapter prompt, no network. Reads only in-memory config / provided catalog snapshots / DB read helpers passed in.
- Expose as admin-only debug endpoint or CLI/dev command behind a default-off flag; not on chat hot path.
- Output includes precedence tier per decision so reviewers can audit "why not chosen".

**Files likely touched:**

- `src/generation/routing/pre-run-analyzer.ts` or `src/models/pre-run-analyzer.ts` (new pure module)
- optional admin read route (e.g. `src/routes/admin/model-routing-debug.ts`) behind admin auth + flag
- tests for analyzer determinism/no-provider-call contract
- docs note in `.plan/release/review-round-checklist.md` only if it becomes part of promotion review

**Acceptance Criteria:**

- [ ] Analyzer performs zero provider/model execution and zero dispatch/queue side effects.
- [ ] Given the same inputs/catalog snapshot, output is deterministic.
- [ ] Output explains precedence: tier 0 hard gates, explicit pin, configured role, scenario ranking, characteristic advisory (or unknown/no-op), static router/selector tie-break.
- [ ] Unknown/missing characteristic/cost/latency/cache is labeled unknown/neutral, never coerced to zero.
- [ ] Gated off by default; admin-only when exposed.
- [ ] Does not change runtime routing behavior.

**Verification:**

- Unit test asserts no provider/adapter/queue functions called (inject fakes that throw if used).
- Golden test for a fixed candidate set shows stable ranking + reason codes.
- Manual run against a real config snapshot in dev confirms it matches selector/router decisions for a pinned case.

**Risks / anti-goals:**

- Risk: analyzer drifts from real routing path. Mitigation: build on shared pure helpers / add parity tests against `ModelRouter` + selector decision fixtures.
- Risk: accidental exposure of sensitive config. Mitigation: admin.system gate, redact secrets, aggregate/ids only.
- Anti-goal: no auto-apply; no background analysis daemon; no model-call "judge".

**Dependencies:**

- Independent of P4 for a static-only version (can rank using existing static/router/selector/role data).
- Full characteristic-aware mode depends on `TASK-shadow-grading-runs-model-characteristics-schema.md` / P4/P6 data contract; keep that as an extension flag.
- Shares contract with `TASK-tier6-advisory-routing-influence-model-characteristics.md`.

**Default-off / kill-switch / privacy:**

Default off. Admin-only. No prompt/content required; request may include synthetic context-size/task metadata only.

**Caveats:** TOCTOU: analyzer snapshot may differ from live runtime state. Security: no secrets/raw prompts; admin-only. Authorization: admin.system. Parallelism: pure function. Partial failure: missing data => unknown/no-op in explanation. Rollback: remove route/module. Stale state: snapshot-bound. Data races: none if pure. Idempotency: deterministic. Observability: explanation output is the audit artifact.

**Do not build:**

No auto-apply, no background analysis daemon, no model-call "judge", no hot-path wiring.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap2-and-fixups-2026-12-05.md` (7)
- `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` (P6)
- `.tmp/research/model-provider-grading-session-autorouting-2026-12-04.md` §3/§5
