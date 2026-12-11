<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: Relay/swarm node mode

**Status:** In Progress
**Priority:** low
**Effort:** Large
**Epic:** epic-federation-offload-quotas.md

**Status Note:**

Residual relay-forwarding slice implemented 2026-12-06 in worktree `impl-relay-forwarding-1206`; that slice **landed on `dev`** (`72a99b262`, `7474096b3`, `3f539d8a2`), so the forwarding ACs below are satisfied by dev code, not by a worktree.

Operator-approved disposition (2026-11-18): Desirable / post-1.0.0 — superseded 2026-12-11: the operator folded this item **into the 1.0.0 release scope**. The remaining 1.0.0 residual is the relay content-plane decision (relay = registry-only forwarder, no mesh content envelope storage), closed in worktree `fold-relay-swarm-1211` (evidence inline on the last AC). Ticket stays In Progress until that worktree lands; no finalize.

Groundwork shipped in the 2026-12-05 startup+federation integration lane (`tree/startup-federation-integration-1205/.tmp/intercom/FIXED-startup-federation-integration-1205.md`): `federation.nodeRole: instance|relay` skips provider/hook init and local workload execution while advertisement, gossip, registry and admin stay live. Status moved to In Progress; the relay workload class and multi-hop forwarding have since shipped (see the residual scope below).

**Summary:**

Add an opt-in federation node mode in which a loop-lore instance advertises itself, persists the federated-instance list, and reroutes work without serving normal local chat/generation. The node is a registry + advertisement + routing participant, not a general-purpose app instance.

**Current seams (verified 2026-12-06; integration-lane paths unless noted):**

- Advertisement already exists: NodeInfo 2.1, host-meta/WebFinger and `/api/instance-state` with instance id, version, uptime, build hash, declared `capabilities` and gossip peers (`src/routes/federation.ts:58-188`). Opt-in via `config.federation.enabled`.
- Federated instance list already exists in four places: `config.federation.peers`/`seeds` (`packages/core/src/config/schema/federation.ts:49-66`), the `mesh_peers` table with workload columns (migration `065_mesh_peer_workload_columns.ts:8-52`), the in-memory gossip `PeerTable` bounded at 1024 entries (`src/federation/gossip.ts:32-35`), and the admin peer panel (`src/frontend/alpine/admin-federation.ts:47-60`).
- Rerouting already exists as workload offload, not general traffic relay: `resolvePeerRoute` (`src/federation/peer-router.ts:211`), `dispatchPeerWorkload` with one remote attempt and one local retry (`src/federation/peer-dispatch.ts:89`), wired into chat generation (`src/generation/generate-route/chat-peer-offload.ts:96,151`). The receiver executes locally at `/api/peer-work/run` (`src/routes/federation.ts:184-188`).
- Node role groundwork is live in the integration lane: `federation.nodeRole` schema (`packages/core/src/config/schema/federation.ts:58`, `packages/core/src/config/schema-class/federation.ts:9`), advertised at `src/routes/federation.ts:163`, detected at `src/federation/peer-capabilities.ts:21-24`, covered by `src/routes/federation-node-role.test.ts:41-73`. Relay workload classes are excluded from selection.

**Missing (why this is not 1.0.0) — re-verified against `dev` on 2026-12-11:**

1. ~~No node role in config~~ — SHIPPED (see current seams): `nodeRole` is now an opt-in config seam. `PeerInstanceKind` (`src/db/enums-federation.ts:28-34`) is still an operator label, not behavior.
2. ~~No relay capability in the closed `PeerWorkloadClass` enum~~ — SHIPPED on `dev`: `PeerWorkloadClass.Relay` exists (`src/db/enums-federation.ts:14-27`) and is in `PEER_WORKLOAD_CLASSES`; `declaredWorkloadClasses` advertises it for `nodeRole: relay` (`src/federation/peer-capabilities.ts:44-56`). The core config enum deliberately omits `relay` from `workloadOffload.classes` (`packages/core/src/config/schema-class/json-schema/federation.ts:69-85`): `relay` is derived from `nodeRole`, never operator-listed, and `declaredWorkloadClasses` drops a configured `relay` entry (`peer-capabilities.ts:51`). Not a gap.
3. ~~No multi-hop forwarding~~ — SHIPPED on `dev`: `src/federation/relay-forwarding.ts` (bounded TTL, visited-origin path, per-hop auth, fail-closed no-next-hop), wired at `src/routes/federation.ts:208-222` and handled at `src/routes/federation-peer-work.ts:178-208`, with the hop headers in `src/federation/peer-work-wire.ts:40-43`.
4. ~~Config trust and `mesh_peers` state are not reconciled~~ — SHIPPED on `dev`: config peers become `trusted` at boot (`src/federation/bootstrap-peers.ts:30-62`), gossip-learned origins stay `pending` (`src/federation/gossip.ts:12-16`), and `authorizePeerWork` requires a trusted registry row plus admin-granted classes (`src/federation/peer-work-auth.ts:105-126`). One effective decision: `mesh_peers.state = trusted` AND an explicit workload grant.
5. ~~Enabling federation also mounts mesh content reserve/deliver and peer-work; a relay-only node needs an explicit decision~~ — DECIDED (operator, 2026-12-06, `docs/ops/bare-metal-deploy.md:335`): a relay is a **registry-only forwarder** — it keeps peer rows and never stores mesh content envelopes. On `dev` the decision was recorded but NOT enforced: `mountMeshApi` mounted reserve/deliver for every federated node (`src/routes/federation.ts:196`), so a relay could store envelopes. Enforced in worktree `fold-relay-swarm-1211` (403 on `/api/mesh-reserve` and `/api/mesh-deliver` for `nodeRole: relay`); see the last AC.
6. Owning epics remain future work and are OUT of this ticket's 1.0.0 residual: `epic-federation-offload-quotas.md:8` Not Started, `epic-local-process-swarm.md:9` Not Started, `epic-multi-instance-reconciliation.md:13` Not Started. The swarm side (CRDT reconciliation, leader election, gossip placement) is a separate epic, not a relay-forwarding residual.

**Scope — first slice (landed in the integration lane, 2026-12-05):**

- `federation.nodeRole` with `instance` (default) and `relay` (opt-in): relays skip provider/hook init and never execute a workload locally, while advertisement, gossip, registry and admin stay live.
- Boot/health line, runbook and tests for advertisement shape, registry persistence and refusal to execute local workloads.

**Residual scope — relay forwarding (2026-12-06) — re-verified 2026-12-11, all four legs now shipped or closed:**

- Add a `relay` workload class to the closed `PeerWorkloadClass` enum (`src/db/enums-federation.ts:14-22`), its iteration list (`:26`), the forward migration, and the `/api/instance-state` capabilities advertisement (`src/routes/federation.ts:163`). `src/federation/peer-capabilities.ts:21-24` currently keys only off `nodeRole`; selection must still honor the class allow-list (`src/federation/peer-work-auth.ts:81-162`).
- Implement multi-hop forwarding at `POST /api/peer-work/run` (`src/routes/federation.ts:185-191`), which registers only `createLocalPeerWorkExecutor`: bounded TTL/hop header, visited-origin path header for loop detection, per-hop auth (each relay verifies the upstream bearer/PSK before forwarding and authenticates the next hop), and fail-closed behavior when no next hop is eligible (`src/federation/peer-dispatch.ts:112-212`, `src/federation/peer-router.ts:238-299`). No TTL, hop count, loop detection or path header exists today (research `.tmp/research/operation-modes-2026-12-05.md:199-203`).
- Reconcile config trust and `mesh_peers` state to one effective decision; a gossip-learned origin never gains workload trust without an admin grant.
- Decide explicitly whether a relay stores mesh content envelopes or only registry rows when `config.federation.enabled` mounts the content plane.
- Tests: a three-hop chain succeeds within TTL; a repeated origin is refused; a missing or tampered per-hop credential is refused; a relay with no eligible next hop fails closed and never executes the workload locally.

**Explicitly NOT in this slice:**

- Multi-hop forwarding of `/api/peer-work/run` was excluded from the first slice; it is now the residual scope above, not a new ticket, and it has since shipped on `dev`.
- CRDT/swarm state reconciliation, leader election, gossip-based placement, ActivityPub identity, or contributor compute nodes.
- Postgres/Docker packaging (deferred by operator directive 2026-11-16).

**Context:**

Filed from the 2026-11-18 release audit as Desirable/post-1.0.0. The current federation surface already advertises instance metadata, persists peers and supports token-gated peer-work dispatch, but every peer runs its own executor; this ticket records the operator-approved direction to separate routing from execution without pulling it into 1.0.0.

**Caveats:** TOCTOU: peer advertisement is a point-in-time claim; re-check eligibility at dispatch. Security: a relay must not trust self-reported origin or capabilities; shared token remains mandatory. Authorization: workload trust is default-false and content trust ≠ workload trust. Parallelism: gossip polls mutate the in-memory peer table; bound and dedupe as today. Lock/unlock lifecycle: n/a. Partial failure: a relay with no eligible peer must fail closed, not silently run locally. Rollback: config flag defaults to `full`; forward migration only. Stale state: config/DB trust drift is the main hazard and must be resolved explicitly. Data races: peer table updates are already bounded; keep one writer. Idempotency: resync passes must be repeatable. Observability: log the node role and route decisions; no user-facing message changes.

**Acceptance Criteria:**

- [x] Relay mode is opt-in and the default boot path is byte-identical.
  - Evidence: `federation.nodeRole` is optional (`packages/core/src/config/schema/federation.ts:58`) and defaults to `instance` (`src/routes/federation.ts:173,201`); the default branch still mounts `createLocalPeerWorkExecutor` (`federation.ts:221`) and `relay-forwarding.test.ts:315-332` pins local execution with HTTP 200 and one executor call.
- [x] A relay node advertises its role/capability, persists peers in `mesh_peers`, and exposes them in the admin panel.
  - Evidence: `/api/instance-state` returns `nodeRole` + `declaredWorkloadClasses` (`federation.ts:173-179`); `coordinator.ts:188` persists the role via migration `032_mesh_peer_node_role.ts`; the admin panel renders peers and their advertised classes from `/api/admin/federation/usage` (`admin-federation-panel.html:50-74`, `responses-federation.ts:74-89`).
- [x] A relay node does not register a local workload executor and cannot execute `/api/peer-work/run` locally.
  - Evidence: the relay branch mounts only `createRelayForwarder` (`federation.ts:199-221`); the no-next-hop test counts zero local executions (`relay-forwarding.test.ts:273-280`).
- [x] Config trust and DB state reconcile to one effective trust decision, with default-deny for gossip-learned origins.
  - Evidence: `authorizePeerWork` requires a trusted registry row and admin-granted classes (`peer-work-auth.ts:105-126`); next hops come only from the trusted registry (`relay-forwarding.ts:65`); `relay-forwarding.test.ts:282-313` shows a gossip origin has no workload trust and is refused 403.
- [x] Runbook, health line and tests cover the new mode.
  - Evidence: relay runbook entries at `docs/ops/bare-metal-deploy.md:334-335`; `/api/health` reports `nodeRole` (`src/routes/health.ts`); 84/84 targeted tests pass, dprint + eslint clean.
- [x] A `relay` workload class is advertised in `/api/instance-state`, persisted in `mesh_peers.capabilities` and selectable by the router
  - Evidence: `PEER_WORKLOAD_CLASSES` + `declaredWorkloadClasses` include `relay` for `nodeRole: relay`; migration `032_mesh_peer_node_role.ts` adds `mesh_peers.node_role` (default `instance`); `touchPeer` persists advertised `nodeRole`; relay next-hop selection uses `listWorkloadPeers("trusted")` + `resolvePeerRoute` with the class allow-list. `federation-node-role.test.ts` and `peer-capabilities.test.ts` pass.
- [x] A three-hop peer-work chain succeeds with a bounded TTL and a visible hop path
  - Evidence: `src/federation/relay-forwarding.test.ts` "three-hop chain succeeds in TTL with a visible hop path" — 3 requests origin → relay1 → relay2 → terminal, TTL 3, response `x-peer-hop-path` = origin,relay1,relay2, terminal executor called once.
- [x] A repeated origin in the hop path is refused (loop detection); a missing or tampered per-hop credential is refused
  - Evidence: same suite tests "a repeated origin is refused…" (400 `federation.workload_relay_loop`; visited hop skipped → 403 no-next-hop) and "missing, tampered and unavailable per-hop credentials are refused" (403 `federation.workload_credential_rejected` for absent/wrong bearer and for a next hop with no stored credential).
- [x] A relay with no eligible next hop fails closed and never executes the workload locally
  - Evidence: same suite test "a relay with no eligible next hop fails closed without local execution" (403 `federation.workload_relay_no_next_hop`, executor count 0) plus `federation-node-role.test.ts` relay case; relay branch never registers `runWorkload`.
- [x] Default `instance` boot path is byte-identical; residual tests pass
  - Evidence: `federationRoutes` still mounts `createLocalPeerWorkExecutor` for the default role; `relay-forwarding.test.ts` "the default instance path still executes locally" and 84/84 tests across 6 affected files pass; `dprint check` and eslint clean on changed files.
- [x] A relay node stores no mesh content envelopes (registry-only forwarder, operator decision 2026-12-06)
  - Evidence: `src/routes/federation-mesh.ts:88` and `:201` refuse `/api/mesh-reserve` and `/api/mesh-deliver` with 403 `FORBIDDEN` when `isRelayNode(config)`; the instance path is unchanged (`src/routes/federation.ts:196` still mounts the content plane for every federated node). Test: `src/routes/federation-node-role.test.ts` "relay refuses mesh content envelopes: registry-only forwarder" asserts 403 on a relay, no `mesh_reservations` row, and a non-403 answer for the default instance role. Runbook: `docs/ops/bare-metal-deploy.md:335`.

## Resolution

All acceptance criteria are satisfied: opt-in relay mode, advertisement/persistence/admin visibility, no local executor, default-deny trust reconciliation, runbook/health/test coverage, the `relay` workload class in the closed enum, bounded-TTL multi-hop forwarding with loop and credential rejection, fail-closed no-next-hop, and the registry-only relay content-plane decision.

The 2026-12-06 forwarding slice landed on `dev` (`72a99b262`, `7474096b3`, `3f539d8a2`); the 2026-12-11 lane `fold-relay-swarm-1211` closes the last residual (relay = registry-only forwarder, no mesh content envelope storage) and rewrites this ticket's residual ACs against dev reality. The ticket stays In Progress until that worktree lands; the swarm side (CRDT reconciliation, leader election, gossip placement) stays with its owning epic. Operator decisions are recorded in `docs/ops/bare-metal-deploy.md:334-335`.

