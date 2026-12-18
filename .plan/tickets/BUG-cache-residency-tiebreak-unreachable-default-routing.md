<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: Cache-residency tie-break is unreachable under default routing gate

**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-model-rankings-history.md

**Summary:**

After landing `model-dispatch-overrides-1205` (P7), cache hints are recorded but never consulted by generation routing under the default config. The tie-break is dead by default, so the "improves autoroute" claim is not proven.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

The worktree-finalization review marked "improves autoroute" as NOT proven because the cache-residency tie-break is unreachable under the default routing gate. Cache hints are recorded, but generation failover only consults the router when `routingReorders()` is true.

**Evidence (file:line):**

- Default gate: `src/generation/routing/router.ts:221-225` `routingReorders()` returns `false` when config is undefined or strategy is `capability-match` with no rules and no fallback cap.
- Consultation gate (dev and post-finalization worktree shape): `src/generation/providers/registry.ts:218-239` only builds candidates and calls router when `signal && routingReorders(routing,)`. Worktree adds `cachedInputTokens` annotation inside that same gated block (`tree/model-dispatch-overrides-1205/src/generation/providers/registry.ts:224-228`), so hints are never read when gate is false.
- Signal is present in real callers: generate route passes `turnSignal` always (`src/generation/generate-route/handler.ts:241-244`); auto-gen passes `AUTO_GEN` (`src/generation/auto-gen/call-llm.ts:164`).
- Hint producer (post-finalization): `src/generation/auto-gen/post-store.ts:154-156` records `noteCachedInputTokens(...)`.
- Router tie-break is correct but only runs when consulted: worktree `router.ts:200-206` sorts by score then `bCache-aCache` then index; default capability-match score is 0.
- Review finding: `.tmp/research/model-grading-worktree-finalization-review-2026-12-05.md` risks/next actions.

git issue: 15d81d3


**Proposed change (minimal):**

- In `buildFailoverList`, when a signal is present, compute candidate cache hints (positive only) and consult the router when `routingReorders(routing)` OR at least one candidate has a positive cached hint. Keep the existing "routing owns whole order" behavior and the existing null-primary fallback.
- Do not enable score-based reordering by default: default strategy remains `capability-match`; with score 0 for all candidates the router changes order only on cache tie-break (and stable index). No new config key required for v1.
- Make the narrow behavior explicit in code comment: "consult only when policy reorders or a real cache hint can break a tie; never reorder on missing cache data".
- Preserve existing eligibility filter semantics; document that explicit `capability:false` candidates are still excluded when router is consulted (already true).

**Files likely touched:**

- `src/generation/providers/registry.ts` (consultation gate / candidate annotation)
- `src/generation/routing/router.ts` (only if a tiny helper is clearer; avoid churn otherwise)
- `src/generation/providers/registry.test.ts` and/or `src/generation/routing/router.test.ts`
- optionally `src/generation/auto-gen/call-llm.test.ts` only if needed for call-site coverage

**Acceptance Criteria:**

- [x] With default routing config (undefined/default capability-match, no rules, no fallbacks) and a recorded positive cache hint for a non-primary provider/model, `buildFailoverList` orders that provider first only as a cache tie-break (no other score/strategy reorder).
- [x] With no cache hints, order is unchanged under default config.
- [x] Missing/zero/non-finite cache hints remain neutral (never demote; never treated as zero preference beyond "no hint").
- [x] Existing explicit routing policies (`routingReorders` true) keep current behavior.
- [x] Safety/eligibility behavior remains fail-closed: explicit `capability:false` still excluded when router is consulted.
- [x] No change to ToS/probe/capability/ledger/breaker/injection/role re-check gates.

**Verification:**

- Unit/integration test around `buildFailoverList`/`sharedRouter` using default config + `noteCachedInputTokens(...)` to prove order changes only when hint exists.
- Add one integration-level test that exercises a real call site seam (`buildFailoverList` as used by `generate-route`/`call-llm` signal path), not only direct `ModelRouter.route()` in isolation.
- Run targeted tests for routing/provider registry (+ any touched auto-gen caller test) before full-suite claims.

**Risks / anti-goals:**

- Risk: eligibility filter starts applying in the narrow hinted case (behavior change vs previous "never consult"). Mitigation: only consult when a positive hint exists; assert capability-false exclusion explicitly.
- Risk: process-global cache hints make tests order-sensitive. Mitigation: use `clearCachedInputTokens()` in tests.
- Anti-goal: no new routing strategy; no default score-based reorder; no always-on router consultation for every request.

**Dependencies:**

- Depends on landing `model-dispatch-overrides-1205` (provides cache hint API/notes). Can be filed now; implementation after finalize.

**Default-off / kill-switch / privacy:**

No new config/daemon. Behavior is bounded to real observed cache-hit hints; missing/unknown => no-op. No prompt/content stored (only provider/model/token-count hint in memory).

**Caveats:** TOCTOU: cache hints are process-global and may be stale; neutral/missing means no-op. Security: no prompt/content; only provider/model/token-count hint. Authorization: n/a (internal routing). Parallelism: process-global hint store requires test isolation. Partial failure: missing hint degrades to unchanged order. Rollback: revert gate change. Stale state: hints can outlive usefulness; bounded by clear/TTL semantics. Data races: in-memory hint store. Idempotency: same hints+inputs => same order. Observability: tie-break reason should be inspectable in tests/debug path.

**Do not build:**

No new routing strategy, no default score-based reorder, no always-on router consultation for every request, no hard gate on cache hint.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap2-and-fixups-2026-12-05.md` (4)
- `.tmp/research/model-grading-worktree-finalization-review-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md`
**Resolution:** Already fixed on dev by landing f51d08834.
