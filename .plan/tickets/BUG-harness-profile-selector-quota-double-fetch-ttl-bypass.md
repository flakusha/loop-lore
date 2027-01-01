<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: Harness profile selector fetches quota reports twice and bypasses TTL

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-external-harness-acp.md

**Summary:**

The P7 live-quota path in `model-dispatch-overrides-1205` adds an unconditional pre-loop `applyUsageReports()` fetch that bypasses TTL and duplicates the in-loop TTL-governed `pollQuota()` path.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

The worktree that makes quota exhaustion live also introduces redundant quota-report fetch/apply: one unconditional pre-loop fetch (`applyUsageReports`) bypasses the TTL and then the in-loop `pollQuota()` may fetch/apply again under TTL/trip rules. This adds extra network calls per profile selection and muddies the single TTL-governed poll contract.

**Evidence (file:line):**

- Worktree shape (post-finalization expected): `tree/model-dispatch-overrides-1205/src/integrations/harness/profile-selector.ts:208-218` `applyUsageReports()` fetches and applies with no TTL; `:279` calls it unconditionally before the tier loop; `:291` still calls `pollQuota()` inside the tier loop.
- Existing TTL-governed path: same file `:345-363` `pollQuota()` checks `quotaPollTtlMs` default 60000 and breaker-trip delta before fetch; applies reports on success; warns on failure (`"harness quota poll failed — report ignored"`).
- Dev baseline for comparison: `src/integrations/harness/profile-selector.ts:279,291,345-363` has only the TTL-governed `pollQuota()` call (inside tier loop, no pre-loop unconditional fetch).
- Review finding: `.tmp/research/model-grading-worktree-finalization-review-2026-12-05.md` medium risk "Redundant uncached usage-report fetch + double-apply".

**Proposed change (minimal):**

git issue: 2fda602


- Remove the unconditional pre-loop `applyUsageReports()` call and use one TTL-governed poll path. Minimal shape: call `await this.pollQuota(name,)` once before the tier loop (so quota is live before admission checks) and remove the in-loop `pollQuota()` call; or equivalently keep one call site only.
- Delete or inline the redundant private `applyUsageReports()` if unused after dedupe; keep a single warning path.
- Preserve behavior: quota reports still applied before `ledger.check()`; breaker-trip invalidation still works; missing adapter / fetch failure remains non-fatal (warn, leave ledger as authority).

**Files likely touched:**

- `src/integrations/harness/profile-selector.ts`
- `src/integrations/harness/profile-selector.test.ts` (or nearest selector tests)
- `src/routes/harness/usage.test.ts` (existing quota-report assertion; extend for "no double fetch / TTL respected" as feasible)

**Acceptance Criteria:**

- [ ] One quota-report fetch path per profile selection decision, governed by `quotaPollTtlMs` / breaker-trip logic.
- [ ] Exhausted quota reports still block admission before ledger/breaker candidate acceptance (live behavior preserved).
- [ ] A selection within TTL does not refetch reports; breaker trip or TTL expiry does refetch.
- [ ] Fetch failure is non-fatal and logged once per poll attempt (no crash, no hard fail-closed beyond existing ledger state).
- [ ] No behavior change to ToS/capability/breaker/ledger/cost/quality ordering.

**Verification:**

- Unit test with fake adapter counting `fetchUsageReports()` calls: two selections within TTL => 1 fetch; after TTL/breaker trip => refetch.
- Existing usage/selector tests remain green.

**Risks / anti-goals:**

- Risk: moving poll pre-loop changes timing relative to tier iteration; acceptable because profile-level quota is profile-scoped, not tier-scoped.
- Risk: removing in-loop poll means a long multi-tier walk won't refresh mid-walk; TTL is 60s so this is not a real regression.
- Anti-goal: no new quota polling service/scheduler; no background refresh.

**Dependencies:**

- Depends on landing `model-dispatch-overrides-1205` (the redundant path exists there). File after finalize.

**Default-off / kill-switch / privacy:**

No new data surface. Uses existing adapter usage-report API; no prompt/content.

**Caveats:** TOCTOU: quota state can change between poll and dispatch; TTL bounds staleness. Security: no new data; existing adapter API only. Authorization: existing harness admin/runtime path. Parallelism: selection is per-request; poll count should be deterministic under test clock. Partial failure: fetch failure warns and preserves existing ledger. Rollback: revert to one-call path. Stale state: TTL-controlled. Data races: in-memory poll timestamp. Idempotency: repeated apply of same report is safe. Observability: single warning path.

**Do not build:**

No new quota polling service/scheduler, no background refresh.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap2-and-fixups-2026-12-05.md` (5)
- `.tmp/research/model-grading-worktree-finalization-review-2026-12-05.md`
**Resolution:** Already fixed on dev by landing f51d08834.
