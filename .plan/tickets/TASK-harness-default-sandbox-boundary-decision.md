<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Default OS sandbox boundary and thread-child key inheritance

**Status:** Blocked

**Priority:** High

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** BLOCKED on two operator decisions (audit §3-end): (1) default OS confinement boundary — `bwrap.ts:assertBubblewrapAvailable:50` requires explicit `sandboxRoot` with no cwd fallback, opt-in only (doc X-17); (2) thread-child provider-key inheritance — delegated/thread children inherit operator provider keys (doc X-12). Record both decisions here before any implementation ticket is filed.

**Summary:**

Decision ticket only: choose the default sandbox boundary for harness turns and whether thread children may inherit operator provider keys, so the implementation slices can be filed against a stated policy instead of per-lane guesses.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§1 sandbox row, §3-end operator decisions): fs bridge is root-confined (`runtime.ts:226-251`), env scrub + secret mounts exist, but there is no default OS sandbox and thread children inherit provider keys. Dedup: no existing ticket owns either decision (grep `.plan/tickets` for `sandboxRoot` defaults / provider-key inheritance, 2026-12-12); `epic-security-sandboxing` owns sandbox policy generally — this decision lands as a note there, not a new policy.

**Acceptance Criteria:**

- [ ] Decision recorded: default boundary (none/opt-in/per-profile) with the `sandboxRoot` requirement stated.
- [ ] Decision recorded: thread-child provider-key inheritance (inherit/scoped/reprompt) with the credential leak surface named.
- [ ] Follow-up implementation tickets filed against the decisions (not in this ticket).
- [ ] Decision note linked from `epic-security-sandboxing`.


git issue: f052525

## Related Files

- `src/integrations/harness/bwrap.ts:30,50`, `src/integrations/harness/runtime.ts:226-251`

**Related:** `epic-security-sandboxing.md`, `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3-end, X-12/X-17)
