<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: TLS-aware probe for lolo autostart

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-interaction-surfaces-audit.md

**Summary:** Make the local-server autostart probe TLS-aware: the probe scheme must follow the resolved API base, and an https loopback base must spawn a server with matching TLS configuration instead of a plain-HTTP child that can never become healthy.

**Context:**

Autostart landed in commit `9bfdfc9a` ("feat(cli,tui): auto-start local server for lolo and harness"), touching:

- `src/cli/server-autostart.ts` — `ensureLocalServer()` probes `${apiBase}/api/health` via `safeFetch` (`defaultProbe`, :83-86) and spawns the child with `defaultSpawn` (:92-98) using only `PORT` and `HOST` env (:148-151).
- `src/utils/api-base.ts` — `getApiBase()` returns `LOOP_LORE_API_BASE_URL` when set, otherwise `http://localhost:${port}`.
- `src/tui/local-server.ts` — the bounded TUI boot that joins the same `ensureLocalServer` promise.

The gap: `loopbackPort()` (:104-119) accepts both `http:` and `https:` loopback bases and returns a port for either, so an https loopback API base is treated as spawnable. But the spawned child is started without any TLS configuration, so the server it launches serves plain HTTP on that port. The health probe then talks HTTPS to a plaintext listener, the child never becomes healthy, and `ensureLocalServer` fails with "server did not become healthy" — the one case the feature is supposed to cover is the one case it breaks on.

The TLS-aware probe was deliberately skipped in that commit. This ticket picks it up.

**Acceptance Criteria:**

- [ ] The health probe scheme follows the resolved API base: `http://` bases are probed over HTTP, `https://` bases over HTTPS. No hardcoded scheme on either side of the probe.
- [ ] An https loopback base with TLS enabled spawns the child with matching TLS bind and certificate configuration, and the health probe succeeds against the spawned server.
- [ ] Trust for a self-signed loopback certificate is handled explicitly at the probe site (e.g. a scoped CA/agent for the loopback origin). Certificate verification is not disabled globally, and no other request path changes behaviour.
- [ ] A scheme mismatch (http base with an https-only server, or vice versa) fails fast with a clear error instead of a generic "did not become healthy" timeout.
- [ ] A certificate failure (unreadable/invalid/mismatched cert) surfaces a distinct, actionable error.
- [ ] Non-loopback API bases still never spawn a server — the loopback-only rule is unchanged.
- [ ] `--no-autostart` and `LOOP_LORE_NO_AUTOSTART=1` behave exactly as before.
- [ ] Hermetic tests cover: http loopback, https loopback with a trusted/self-signed cert, scheme mismatch, and certificate failure. Tests do not depend on a real TLS handshake against the network.
- [ ] No new dependency is added — reuse the existing TLS/cert provisioning helpers (`ensureTlsCerts()` and the `server.tls` config section).

**Caveats:**

- Partial failure: the probe scheme, the spawned child's TLS configuration, and the cert-trust decision must not drift apart — a probe that trusts a self-signed cert the child does not serve is a silent downgrade.
- Security: adding an explicit trust exception for a loopback origin must be scoped to that origin only; a blanket `rejectUnauthorized: false` is not acceptable.
- Rollback: if TLS spawning cannot be made to work, the safe fallback is to refuse to spawn for https loopback bases (explicit error) rather than spawning a plaintext server on a TLS port.
- Stale state: the singleton `active` promise in `src/cli/server-autostart.ts` is shared across callers; a failed https attempt must clear it exactly like the current failure path does, or later callers inherit a poisoned promise.
- Observability: the failure messages must name the scheme and the base, so an operator can tell "server not running" from "TLS misconfigured".
- Parallelism: the TUI (`src/tui/local-server.ts`) and the CLI (`bin/lolo.ts`) share the same `ensureLocalServer` singleton; the TLS path must not introduce a second spawn path.
