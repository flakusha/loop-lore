<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: XDG instance slug collides on the same port with a different host, and on port 0

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-multi-instance-reconciliation
**Tags:** instance, xdg, state-dir, port, host
**Caveats:** slug format change, ephemeral-port identity, windows path sanitisation

**Summary:**

The instance slug is built from the port only (`packages/core/src/config/state-dir.ts:94-97`) — no host, no interface, no instance discriminator — and `PORT=0` is accepted as an identity. Two instances on the same port but different interfaces bind successfully and silently share one database, and every ephemeral (`port 0`) instance collapses to the slug `port-0`.

Explicitly NOT building:

- Automatic detection or listing of other running instances.
- A registry of instance names, ports or health.
- A hostname/interface-derived slug beyond the sanitised bind host.

**Context:**

`state-dir.ts:94-97` builds the slug from the port only. `configs/config.server.toml:7` sets `host = "localhost"`, and `sections/server.ts` has no port-0 guard in the slug path. Runtime proof from report 01 §(c) F3: two instances on the same port with different hosts → both `/home/flak/.local/state/loop-lore/port-3000`; `PORT=0` → slug `port-0`.

Failure scenario: instance A binds `0.0.0.0:3000`, instance B binds `127.0.0.1:3000` (or a second network interface). Both bind successfully — no `EADDRINUSE`, so the port-conflict guard never fires — and both resolve to `port-3000`, i.e. one database. Worse, `PORT=0` (ephemeral port, explicitly allowed by `configs/env.yaml:45` "0 = random") maps **every** ephemeral instance to `port-0`: two throwaway instances silently share one DB.

Minimal fix (report 01 §(c) F3): include the bind host in the slug (`port-<port>-<sanitized-host>`) and refuse `port-0` as a slug source (fall back to a per-process discriminator, e.g. the PID or a random suffix) — a port of 0 carries zero identity information.


git issue: 2f43dc0

Related: `BUG-xdg-instance-slug-not-derived-from-configured-port` (the port must reach the slug at all).

**Acceptance Criteria:**

- [ ] The slug includes the sanitised bind host, so the same port on different hosts resolves to different instance directories (resolver test).
- [ ] A port of 0 never produces the slug `port-0`; a per-process discriminator is used instead.
- [ ] The host component is sanitised for Windows and macOS path shapes (no `:` or `/` in a directory name).
- [ ] Two instances that bind the same port on the same host still collide loudly rather than silently (port-conflict path).
- [ ] The changelog states the new slug format and names the old one.
- [ ] Tests passing, documentation updated.
**Resolution:** Already fixed on dev by landings b143e1481, d6f0847af, dd83968e5.
