<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Scope first-boot config.local.yaml per instance

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** (none — proposed epic never materialized)
**Epic Note:** original value "epic-local-multi-instance-federation" preserved 2026-10-23; no epic file exists.
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Give each `--instance` / `LOOP_LORE_INSTANCE` its own first-boot `config.local.yaml` instead of sharing the checkout-wide file.

**Context:**

`docs/guide/state-and-instances.md:183-184` records the current choice: "`config.local.yaml` (`config/` dir, mode `0600`) — first-boot generated PII secrets. This one lives with config, not state." Everything else secret-bearing is instance-scoped: DB, uploads, TLS certs and backups under `$STATE/<instance>/` (`docs/spec/xdg-state-storage.md:11-16`). Two instances from one checkout therefore share PII secrets while their DBs and certs are isolated. The generator pins the file next to config (`packages/core/src/config/load/first-boot.ts:42`, `FIRST_BOOT_FILE`), and dev-mode skips promotion entirely (`:173-174`).

Decision recorded here rather than silently changed in code: default to one first-boot file per instance under the instance state dir, with a one-time back-compatibility migration of the existing checkout-level file. Do not change which sections receive generated secrets.

**Direction:**

1. Resolve the first-boot target through the existing instance-dir resolver (`packages/core/src/config/state-dir.ts:140-166,238-243`), preserving the `NODE_ENV=development` skip and the "skip when any config file already exists" guard.
2. On first boot, migrate the legacy checkout-level file into the instance dir once at mode `0600`, logging the move; never overwrite an existing instance file.
3. Update `docs/guide/state-and-instances.md:183-184` and the `docs/spec/xdg-state-storage.md` precedence table to name the instance-scoped path.
4. Add a two-instance regression: distinct secrets per instance, no shared file, mode `0600`.

**Acceptance Criteria:**

- [x] Two instances from one checkout no longer share first-boot secrets
- [x] The legacy checkout-level file is migrated once, never silently duplicated or overwritten
- [x] Secret file mode stays `0600`; the dev `NODE_ENV` skip is unchanged
- [x] Docs name the instance-scoped path and the migration behavior
- [ ] Two-instance regression test passes; `bun run check` green

**Verification note:** targeted config/first-boot tests pass; full `bun run check` not run in this lane.

**Related Tickets:**

- `TASK-config-init-close-pii-node-env-boot-gate-promote-defaults-to.md`
- `TASK-deinstallation-scenarios-clean-removal.md`
- `BUG-async-spill-and-tui-logs-are-cwd-relative-so-local-instances.md`

**Out of Scope:**

- Encrypting secrets at rest; changing which config sections receive generated secrets.
