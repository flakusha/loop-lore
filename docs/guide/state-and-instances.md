<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# State and instances

Runtime state (SQLite DB, uploads, TLS certs, backups) lives under the
XDG state dir — never inside the repo checkout. `git clean -fdx` and
repo deletion no longer destroy user data.

## Where state lives

`$STATE` is `$LOOP_LORE_STATE_DIR`, else `$XDG_STATE_HOME/loop-lore`,
else `~/.local/state/loop-lore`. Every server, TUI, and CLI command
resolves the same root, so all of them see the same data.

## State-dir guard

Two layers keep the real default instance (`~/.local/state/loop-lore`) out
of test runs:

- **Test preload.** `tests/setup-globals.ts` points `LOOP_LORE_STATE_DIR`
  (and with it `XDG_STATE_HOME`) and `LOOP_LORE_SPILL_DIR` at per-worker
  temp directories whenever they are unset, cleaning them up on exit.
  Tests that mutate these variables must save the preload value and
  restore it in `afterEach`/`finally`, or pass an explicit env object —
  they must never target the real default instance.
- **Guard test.** `src/config/state-dir-guard.test.ts` hard-fails when the
  test process's `resolveInstanceDir()`, `DATA_DIR`, or
  `LOOP_LORE_SPILL_DIR` resolve under `~/.local/state/loop-lore`.

At runtime the same knobs are guarded differently: a
`LOOP_LORE_STATE_DIR` or `LOOP_LORE_DB_PATH` pointing at a protected
system directory is not fatal — the runtime logs a one-line warning and
falls back to the default resolution.

## Per-instance env file

Each instance can carry its own environment in `<instanceDir>/env`
(`KEY=value` lines, `export` prefixes and quotes allowed). First boot
seeds it mode `0600` with generated secrets; later boots load it setting
only keys that are not already in the process env, so real env always
wins. Put per-instance overrides there — `LOOP_LORE_STATE_DIR`,
`LOOP_LORE_SPILL_DIR`, credentials — instead of exporting them globally,
so each instance resolves its own state root. The file is plain
`KEY=value` parsing, not a shell script.

## Per-instance directories

`<instance>` is selected in this order:

1. `LOOP_LORE_INSTANCE` — the `--instance <name>` flag sets it and wins over
   a pre-existing env value.
2. The effective server bind (loaded `config.server`: flag > env > config file
   > default): `port-<port>`, plus `-<host>` when the host differs from the
   default `localhost`. The same port on different hosts therefore gets
   different dirs.
3. `PORT` / `HOST` env when no bind port is configured. When `PORT` alone
   picks the dir, a one-line stderr warning names it (once per process).
4. `default` when none of the above is set.

An ephemeral port of `0` cannot name a stable dir: resolution throws and asks
for `--instance` / `LOOP_LORE_INSTANCE`. The HTTP server and the MCP/ACP stdio
mains pin the effective bind at startup (`setEffectiveServerBind`), so every
resolver that omits an explicit `server` argument derives the DB and runtime
dirs from the same slug; an explicit `server` argument still wins.

| Path | Contents |
| --- | --- |
| `$STATE/<instance>/loop-lore.db` | Live SQLite database |
| `$STATE/<instance>/uploads/` | Gallery assets (`raw/`, `compressed/`, thumbs) |
| `$STATE/<instance>/certs/` | TLS `key.pem` + `cert.pem` (auto-generated) |
| `$STATE/<instance>/backups/db/` | DB snapshots (see "Database backup and restore") |
| `$STATE/<instance>/stdio-proxy.token` | Bearer token for the stdio-proxy listener (owner-only `0600`, minted at boot) |
| `$STATE/<instance>/stdio-proxy.addr` | Listener `host:port` written at boot (read by bare `--proxy` shims; removed on clean shutdown) |

Every row above uses the SAME resolved `<instance>`: the database, exec log, uploads, certs and backups all live in that one directory. A configured absolute `assets.uploadDir` or `server.tls` path is the operator's explicit choice and wins.

Run a second copy with `--instance demo` (or
`LOOP_LORE_INSTANCE=demo`) and the two never share a sqlite file.
Two writers on one file stay forbidden: the runtime warns loudly when
`LOOP_LORE_DB_PATH` is pinned, but it cannot detect a second process on the
same file.

### Restart recovery and instance identity

Every in-flight row (`generation_attempts`, `request_results`,
`scenario_fragments`, emotion-avatar `generation_jobs`) carries the slug of
the instance that started it. At boot an instance's restart-recovery sweeps
fail only rows owned by that instance and ownerless rows; in-flight rows of
a sibling instance on a shared database are live work there and are never
touched. An instance's slug must therefore stay stable across restarts —
pin it with `--instance` / `LOOP_LORE_INSTANCE` rather than relying on a
port-derived slug that a port change would alter. Rows of a retired or
renamed instance are not swept automatically: a stale owner slug keeps its
rows in flight until an operator intervenes — with the operator sweep
below.

### Operator sweep of a retired instance

When an instance is retired, renamed, or its port-derived slug changed, its
in-flight rows stay stuck: attempts answer idempotent retries with 409,
requests never reach a terminal state, fragments can never be claimed again.
Nothing fails them on its own — there is no instance liveness registry, so
the decision stays with the operator. From any instance that shares the
database, an admin (`admin.system`) calls:

```
POST /api/v1/admin/instances/sweep-owner
{ "ownerSlug": "<retired-instance-slug>" }
```

1. **Dry-run first.** The call is a dry-run by default and answers
   `{ ok, applied: false, targetSlug, counts }` with the rows that *would*
   change per store (`generation_attempts`, `request_results`,
   `scenario_fragments`, `generation_jobs`, `background_jobs`,
   `harness_queue_turns`). A dry-run writes nothing and leaves no audit entry.
   Confirm the slug is really the retired one and the counts look right.
2. **Apply explicitly.** Repeat with `"dryRun": false`. The rows of that
   slug alone are driven to the same terminal state a boot would produce:
   attempts, requests and emotion-avatar jobs fail with
   `restart_interrupted`, IVSS fragments fail (their scene fails too, so a
   fresh take can be queued), harness turns fail with `interrupted`, and
   journaled `background_jobs` rows are released. The response reports the
   per-store counts and one audit-log entry is written (actor, target slug,
   counts) — visible in the admin audit log as action `sweep-owner`.

What it never touches: rows owned by **any other slug**, and **ownerless**
rows (`owner_slug` is null — possibly live work of a slug-less instance).
IVSS renders are failed, never adopted from the provider, and journaled jobs
are failed, never resumed into the sweeping instance. The call is refused
with 409 for the calling instance's own slug (it is not retired) and with
400 for a slug that is empty, longer than 128 characters or outside
`[A-Za-z0-9._-]`. An unknown slug simply reports all-zero counts. Re-running
after an applied sweep changes nothing, so the call is safe to repeat; each
applied run adds one audit entry, a zero one included.

## Overrides

Explicit paths always win and skip the instance dir:
`LOOP_LORE_DB_PATH`, `ASSETS_UPLOAD_DIR`, `TLS_KEY` / `TLS_CERT`,
`LOOP_LORE_BACKUP_DIR`, and the `getDatabase(path)` argument.

### Database file

The live SQLite file is chosen by the `getDatabase(path)` argument, else
`LOOP_LORE_DB_PATH`, else `$STATE/<instance>/loop-lore.db`, where `<instance>`
is resolved from the effective bind above. `config.db.sqliteFilename` is
currently ignored at runtime — the runtime never reads it — so set
`LOOP_LORE_DB_PATH` (or pass a path to `getDatabase(path)`) to move the
database.

## Database backup and restore

### Where backups land

Snapshots go to a `db/` subtree of the instance archive root, so they never
mix with file archives:

- Default: `$STATE/<instance>/backups/db/`
- With `LOOP_LORE_BACKUP_DIR=<root>`: `<root>/<instance-slug>/db/` — the env
  value is a root, not the snapshot dir itself; the instance slug is still
  appended, so two instances on a shared volume keep separate pools.

### Taking a backup

Admin panel → **Backups** tab → **Create backup**, or
`POST /api/admin/db/backup` (admin permission required). The snapshot is
taken with SQLite `VACUUM INTO`, which serializes against writers for a
consistent point-in-time copy, and the result is verified to be a SQLite
database before it is reported as created. `GET /api/admin/db/backup` lists
existing snapshots with name, size, and modification time.

The same tab downloads a snapshot with **Download** and accepts a validated
`.db` file through **Upload snapshot**; both routes require `admin.system`.

### Scheduled snapshots

Set `[db] backupEnabled = true` (default `false`) to let the existing
event-driven backup scheduler write a `VACUUM INTO` snapshot on chat-end,
asset-upload, world-save and explicit DB-snapshot triggers. No second timer
is started; leaving the flag off keeps the manual-only flow.
`[db] snapshotRetention` (default `10`, minimum `1`) caps the files kept in
the backup directory: after each scheduled write the oldest snapshots beyond
the cap are pruned. Retention applies to manual snapshots in the same
directory too.

### Restoring a backup

Admin panel → **Backups** tab → **Restore** on a snapshot, or
`POST /api/admin/db/restore` with body `{ "name": "<snapshot>", "confirmation": "RESTORE" }`:

1. The target is validated as a SQLite database (magic-byte check); a
   non-database file is rejected before anything is touched.
2. A snapshot of the current live database is written first — your rollback
   point, reported back as `preRestoreBackup`.
3. The live handles are closed, stale `-wal`/`-shm` sidecars are removed, and
   the snapshot atomically replaces the live database file.
4. The response carries `restartRequired: true`.

**Restart the server after a restore.** Handles captured before the restore
are dead once the file is replaced, so the process must be restarted before
the restored database is served. If a restore turns out wrong, restore the
pre-restore snapshot from the same `db/` directory the same way.

### JSON dump and restore (SQLite only)

`bun run db:dump [--name <name>] [--gzip]` writes a directory bundle under
`$STATE/<instance>/backups/db/json/<name>/` (or `<root>/<instance-slug>/db/json/<name>/`
when `LOOP_LORE_BACKUP_DIR=<root>` is set). The bundle holds `manifest.json`
plus one `<table>.jsonl` file per table, or `<table>.jsonl.gz` with `--gzip`.
`<name>` must be a bare directory name (no separators or `..`); omitted, it
defaults to
`loop-lore-<instance-slug>-<ISO timestamp with : and . replaced by ->-<8-char random suffix>`.
As with every CLI command, `--instance <name>` / `LOOP_LORE_INSTANCE` selects
the instance.

This is a portable SQLite checkpoint — there is no Postgres equivalent, and
`bun run db:restore <name>` is **replace-only**: it rebuilds and swaps the
whole live database file, never merging rows into an existing one.

1. Restore validates the manifest (table set, kinds, file names, per-table
   SHA-256 checksums), the migration fingerprint (migration names and content
   hashes must match this build), and table columns/rowid layout against the
   migrated schema. Any mismatch fails before the live file is touched.
2. A fresh database is built at the current migration head, rows are loaded
   with triggers dropped, and row counts, foreign keys and
   `PRAGMA integrity_check` are verified. A pre-restore `VACUUM INTO`
   snapshot is then written, the live handles are closed, stale WAL/SHM
   sidecars are removed, and the validated file replaces the live database.
3. The CLI prints the pre-restore snapshot name and `Restart required.`
   **Restart the server before serving the restored database** — just as for
   a snapshot restore above. To roll back, restore the reported pre-restore
   snapshot from `$STATE/<instance>/backups/db/`.

## Secret-bearing files

- `$STATE/<instance>/certs/key.pem` — TLS private key (openssl
  default permissions; restrict with `chmod 600` on shared hosts).
- `$STATE/<instance>/stdio-proxy.token` — bearer token for the
  local-only stdio-proxy listener (Design B). Minted at boot when an
  inbound server is enabled, `0600`, self-healed on every read. A
  `--proxy` shim presents it on its handshake line; bad/missing tokens
  are refused and audited. Never copy it off the host.
- `$STATE/<instance>/config.local.yaml` (mode `0600`) — first-boot
  generated PII secrets, scoped per instance. A legacy checkout-level
  `config.local.yaml` is moved into the first booting instance's dir once
  (never overwritten); later instances generate their own.

## Stdio while the server runs (Design B)

The MCP/ACP stdio mains accept `--proxy [host:port]`: the thin shim
process owns stdio and relays bytes to the running server's loopback-only
listener instead of opening the database itself. Every op runs through the
live facade registry and DB-backed history server-side, so proxied ops are
audited exactly like local turns. With no address, `--proxy` reads
`$STATE/<instance>/stdio-proxy.addr` (same instance dir, so the same
environment the server runs with). The listener bind
(`integrations.inbound.proxyBind`) defaults to `127.0.0.1`; a non-loopback
value refuses to start — remote bind needs TLS+token and is a future
ticket. Never-stop semantics: stdio EOF/close ends only that relay
connection; the server and its listener keep running.

## Moving legacy repo-local data

No auto-migration: if `packages/core/loop-lore-data/` exists from an
older checkout, the server logs a one-per-process warning with the
exact `cp -a` move, serves the new (empty) location, and leaves the
legacy copy readable until you remove it.
