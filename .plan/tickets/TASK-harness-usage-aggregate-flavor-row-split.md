<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness usage aggregate flavor row split

**Type:** TASK
**Status:** Not Started
**Priority:** P1
**Effort:** Small
**Tags:** harness, usage, analytics
**Caveats:** Decide collapse versus distinct rows for legacy-NULL history; if split, use an explicit legacy marker rather than coalescing into the current flavor.

**Summary:** Usage aggregate rows are keyed per `(profile, effective flavor)`, so a profile with NULL-flavored legacy rows plus newer rows carrying a different persisted flavor yields two rows; queue-wait rows are config-mapped only.

**Context:** Rows are keyed by `aggregateKey(profile, flavor)` (`${profile}\u0000${flavor}`). Flavor is resolved from the row's persisted `flavor` via `coalesce("flavor", <current config mapping>)`, and queue-wait rows come from `harness_queue_turns`, which has no flavor column and is config-mapped only. Decide and encode collapse-versus-split for legacy NULL rows versus newer persisted flavors while preserving the admin gate and instance scoping.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Decide and encode the collapse-versus-split rule for NULL-flavored legacy rows and newer persisted-flavor rows (explicit legacy marker if split).
- [ ] Regression test covers NULL-history rows plus a differing persisted/current-config flavor mapping.
- [ ] Queue-wait mapping uses the same decision or documents why it remains config-mapped; admin gate and instance scoping stay unchanged.

## Evidence

- `src/routes/harness/usage-aggregate.ts:66-73` — flavor map built from current profile config.
- `src/routes/harness/usage-aggregate.ts:81-83` — `aggregateKey(profile, flavor)` returns `${profile}\u0000${flavor}`, keying rows per profile and effective flavor.
- `src/routes/harness/usage-aggregate.ts:101` — effective flavor coalesces to `unknown`.
- `src/routes/harness/usage-aggregate.ts:161-180` — queue-wait rows are config-mapped only.
- `src/db/schema-core.ts:360-385` — `HarnessQueueTurns` has profile but no flavor field.
- `src/routes/harness/usage-aggregate.ts:144` — local-instance filter.
- `src/routes/harness/usage-aggregate.ts:203` — admin-system permission gate.