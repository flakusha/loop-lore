<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Add TLS coverage for two local instances

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** (none — proposed epic never materialized)
**Epic Note:** original value "epic-local-multi-instance-federation" preserved 2026-10-23; no epic file exists.
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Exercise the two-local-instance federation path over HTTPS, not HTTP loopback only.

**Context:**

The shipped two-instance e2e is HTTP-only: `tests/e2e/two-instance-federation.test.ts:96` sets `tls: undefined` and `:104` builds `http://127.0.0.1:${server.port}`. `TASK-add-a-two-instance-local-federation-dev-harness-and-runbook.md:49` explicitly lists "TLS between the two local instances" as Out of Scope, and `TASK-add-a-federation-e2e-test-that-boots-two-real-servers.md:24` directs ephemeral plain-HTTP servers.

Federation already has TLS trust material: per-peer CA plus SPKI pre-flight in `src/federation/peer-fetch.ts:43-61,103-129`, `PeerAuthMode.Tls` in `src/db/enums-federation.ts:39-45`, and per-instance cert provisioning in `src/server/start.ts:307-333`. None of it is exercised between two live HTTPS instances. The HTTPS listener no longer derives its port from the HTTP port: it uses `config.server.httpsPort ?? 0` (`SERVER_HTTPS_PORT`, default `0` = ephemeral) at `src/server/start.ts:366-377` (`packages/core/src/config/schema-class/env-map.ts:138`, `packages/core/src/config/sections/server.ts:60-66`; docs `docs/ops/secure-startup.md:19,39-40`, `docs/spec/users-sessions.md:128`). Two TLS instances can both use the default ephemeral port, or set distinct explicit `server.httpsPort` / `SERVER_HTTPS_PORT` values when a fixed port is required.

**Direction:**

1. Boot both instances with TLS certs under distinct instance state dirs (`$STATE/<instance>/certs`), leaving `server.httpsPort` at its default `0` (distinct ephemeral HTTPS ports) or setting a distinct `SERVER_HTTPS_PORT` per instance.
2. Drive one mesh content exchange and one peer-work dispatch over HTTPS, with the peer CA/SPKI pin configured per instance; include the negative case where an untrusted certificate is refused.
3. Assert peer origins use `https://` and no plaintext listener carries the federation traffic.
4. Record the exact env/cert setup in the harness runbook; no fixed ports, no external network.

**Acceptance Criteria:**

- [x] Two HTTPS instances boot from one checkout with independent per-instance certs and either an ephemeral `server.httpsPort = 0` or distinct explicit `SERVER_HTTPS_PORT` values
- [x] Mesh reserve/deliver and peer-work succeed over HTTPS with per-peer CA/SPKI validation
- [x] An untrusted or self-signed peer certificate is refused
- [x] Peer origins are `https://` and no plaintext listener carries federation traffic
- [x] The harness runbook documents cert/env setup; no fixed ports or public network
- [ ] `bun run check` green

**Verification note:** `E2E_SAFEGUARD=1 bun test tests/e2e/two-instance-federation.test.ts` passes (5/5); full `bun run check` not run in this lane.

**Related Tickets:**

- `TASK-add-a-two-instance-local-federation-dev-harness-and-runbook.md`
- `TASK-add-a-federation-e2e-test-that-boots-two-real-servers.md`
- `BUG-fix-server-fail-closed-when-configured-tls-certs-cannot-be-p.md`

**Out of Scope:**

- TLS termination by an external proxy; production ACME/compose packaging (`epic-deployment-topologies.md`).
