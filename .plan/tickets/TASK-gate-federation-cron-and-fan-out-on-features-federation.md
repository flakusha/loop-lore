<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Gate federation cron and fan-out on features.federation

**Status:** In Progress
**Priority:** medium
**Effort:** Small
**Epic:** epic-federation-offload-quotas.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Gate federation cron jobs and chat fan-out on `features.federation`, not just `config.federation.enabled`.

**Context:**

Federation routes are mounted only when the resolved feature surface includes federation (`src/app/register-plugins.ts:74`). The background jobs test only config (`src/cron/jobs.ts:141,165,180,197`) and the chat sender does the same (`src/routes/messages/post-insert.ts:76`). A `local-only` profile with `federation.enabled = true` therefore polls peers, drains the outbox, reconciles storage and fans out chat content while the mesh receiver routes are not mounted — wasted work and undeliverable rows. This is research gap P2-10 (`.tmp/research/operation-modes-2026-12-05.md:447-452`). No ticket found: `.plan/tickets/` has no `features.federation` reference and `giwt search "features.federation"` returns no matches.

**Direction:**

1. Thread the resolved `FeatureSurface` (or a `features.federation` boolean) through to the four cron registrations and `runPostInsertChatEffects` / `replicateChatMessage`, reusing `featuresForOpts` / `resolveFeatures` (`src/features/surface.ts:15-17`).
2. Gate each job and the fan-out on `features.federation && config.federation.enabled`; keep the `relay-only` profile working, since its surface includes federation.
3. Test both sides: `local-only` + `enabled=true` skips gossip, resync, outbox drain, storage reconcile and writes no `mesh_outbox` row on message create; `full` and `relay-only` + `enabled=true` retain current behavior.

**Acceptance Criteria:**

- [x] `local-only` with `federation.enabled = true` skips all four federation cron jobs
- [x] `local-only` with `federation.enabled = true` writes no fan-out / `mesh_outbox` row on chat write
- [x] `full` and `relay-only` profiles retain current federation behavior
- [ ] Tests pin both the gated and ungated paths; `bun run check` green (targeted gates only this lane; full check belongs to the landing driver)

**Related Tickets:**

- `TASK-wire-the-chat-write-path-to-fanoutcontent-as-the-production-.md`
- `TASK-bootstrap-mesh-peers-from-config-federation-peers-at-boot.md`
- `FEAT-relay-swarm-node-mode.md`

**Out of Scope:**

- Changing profile definitions; making `config.federation.enabled` imply the feature surface.

git issue: 6ca6145