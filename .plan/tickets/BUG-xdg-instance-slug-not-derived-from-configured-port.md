<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: XDG instance slug is not derived from the effective configured port

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-multi-instance-reconciliation
**Tags:** instance, xdg, config, port, state-dir, data-loss
**Caveats:** slug format change relocates existing instance dirs, port-conflict hint wording, config-layer dependency

**Summary:**

The instance slug is derived from the `PORT` **env var** only (`packages/core/src/config/state-dir.ts:89-99`), so the shipped config-file port (`configs/config.server.toml:6` `port = 7169`) never reaches the slug. Two config-file-driven instances therefore resolve the same `default` instance directory, and the app's own port-conflict hint ("use a different port via the PORT env var") silently moves the operator to a brand-new empty database.

Closes findings **F1** (port-conflict hint points at an empty database) and **F2** (slug is `default` for every config-driven instance) from `.tmp/research/01-multi-instance-state-isolation.md` §(c).

Explicitly NOT building:

- A per-instance project/owner/visibility model.
- Automatic migration of existing `default` instance directories.
- A slug format that encodes anything other than the effective port and (see the sibling ticket) the bind host.

**Context:**

Two independent failures with one root cause — the slug does not know the port the server actually binds to:

1. **F2 (identity).** `state-dir.ts:89-99` reads only `LOOP_LORE_INSTANCE` and `process.env.PORT`. `env-map.ts:109` maps `PORT` → `server.port`, but nothing maps a config-file `server.port` → slug. Runtime proof from report 01 §(c) F2: config-file ports 7169 vs 7170, no `PORT` env → both resolve to `/home/flak/.local/state/loop-lore/default`. Two processes on one SQLite file: concurrent migrations at boot, `SQLITE_BUSY` write failures, WAL contention, and asset rows pointing into the wrong upload dir. The shipped doc admits it ("Config-file-only ports share the `default` instance dir — set `LOOP_LORE_INSTANCE` for a stable name") — a documented landmine, not a fix.
2. **F1 (the hint).** `src/server/port-conflict.ts:67-73` prints "use a different port via the PORT env var (server.port), e.g. PORT=7170". Following that advice changes the slug from `default` to `port-7170`, so the operator boots a zero-user, zero-chat, zero-asset instance and concludes the data is gone. The port conflict was the only thing that protected them, and the app's own remedy defeats it.

git issue: 9572396


Fix (report 01 §(c) F1/F2 minimal fix):

- Make the port→slug derivation read the **effective** port — the same resolved `config.server.port` the server binds to — not just the env var. Precedence becomes `LOOP_LORE_INSTANCE` > effective `server.port` > `PORT` env > `default`.
- Make the port-conflict hint name the instance instead of implying that changing the port is neutral:

```
`Stop it, or use a different port ${hint}. ` +
`If this is a second instance, set LOOP_LORE_INSTANCE=<name> too — ` +
`each instance has its own database.`
```

Related: `BUG-xdg-instance-slug-collides-on-same-port-different-host` (the host must also reach the slug).

**Acceptance Criteria:**

- [ ] `resolveInstanceSlug` receives the effective `server.port` (config value included) instead of reading `process.env.PORT` directly.
- [ ] Two instances with config-file ports 7169 and 7170 and no `PORT` env resolve two different instance directories (covered by a resolver test).
- [ ] `LOOP_LORE_INSTANCE` still wins over every other source.
- [ ] `PORT` env still works as a fallback when no config port is known.
- [ ] The port-conflict message mentions `LOOP_LORE_INSTANCE` and states that each instance has its own database.
- [ ] The changelog states that the default instance directory name changes for config-file-driven instances and names the old and new locations.
- [ ] Tests passing, documentation updated.
**Resolution:** Already fixed on dev by landing b143e1481.
