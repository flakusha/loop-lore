<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Instance project prune federation off

**Status:** Done
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Land the ungated local cron prune variant for instance projects (prune runs even with federation off), canonical commit `c0d57b445` on the unlanded `gapclosing-1224` stack.

**Context:**

Filed by the 2026-12-24 plan reconciliation (Cluster P, A3; plan D-d). The gossip-piggyback prune `e6d242542` IS on dev but does NOT close this ticket - only the ungated cron variant (`c0d57b445`, currently only on `gapclosing-1224`) satisfies it. Implementation waits for gapclosing to land first (landing tracker A13 flips this ticket with SHAs). Git issue `8f847c7`.

**Acceptance Criteria:**

- [x] Ungated cron prune variant landed on dev (canonical `c0d57b445` or
  verified equivalent), prunes with federation off — VERIFIED EQUIVALENT
  `db763da5b` (fix(cron): prune stale instance projects without federation):
  `projects.instance-prune` job, src/cron/jobs.ts:305-318, schedule `0 3 * * *`,
  no federation gate, comment states the local-only intent verbatim
- [x] Tests cover prune firing with federation disabled and enabled —
  src/cron/jobs.test.ts:228-289 ("projects.instance-prune registers daily and
  prunes ungated with federation off": federation.enabled=false +
  resolveFeatures("local-only"), stale row deleted, fresh kept); the enabled
  path prunes via the same ungated job plus gossip-poll-end prune
  (src/federation/gossip-service.ts:278-280)
- [x] Ticket flipped with landing SHA by the gapclosing actualization tracker; `e6d242542` never cited as closing evidence

**Status note (2026-12-29):** Done — closing code is landing SHA `db763da5b`
(fix(cron): prune stale instance projects without federation),
`src/cron/jobs.ts:305-318` (`projects.instance-prune`, `0 3 * * *`, no
federation gate), tests `src/cron/jobs.test.ts:228-289`. `e6d242542` was
never used as closing evidence.

**Resolved:** 2026-12-29 registry-driven close: git issue 8f847c7 (registry tip: 85154d2f4 Konstantin Fedotov Auto-closed: appended .md marker marks TASK-INSTANCE-PROJECT-PRUNE-FEDE)
