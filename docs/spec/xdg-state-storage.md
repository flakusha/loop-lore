<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# XDG state storage

Runtime state (SQLite DB, uploads, TLS certs, backups) lives under the XDG
state dir — never inside the repo checkout. `git clean -fdx` and repo deletion
no longer destroy user data.

## Precedence

Explicit path env > XDG default > config-file value:

| Knob | Explicit env (wins) | XDG default | Config file |
| --- | --- | --- | --- |
| Live DB | `LOOP_LORE_DB_PATH` / `getDatabase(path)` arg | `$STATE/<instance>/loop-lore.db` | `db.sqliteFilename` **IGNORED** at runtime |
| Uploads | `ASSETS_UPLOAD_DIR` | `$STATE/<instance>/uploads` | `assets.uploadDir` honored when no env is set |
| TLS key/cert | `TLS_KEY` / `TLS_CERT` | `$STATE/<instance>/certs/key.pem`, `cert.pem` | `server.tls` honored when no env is set |
| Backups | `LOOP_LORE_BACKUP_DIR` | `$STATE/<instance>/backups/db/`; with `LOOP_LORE_BACKUP_DIR=<root>` → `<root>/<instance-slug>/db/` | n/a |
| Whole tree | `LOOP_LORE_STATE_DIR` | — | n/a |
| First-boot secrets | n/a | `$STATE/<instance>/config.local.yaml` | checkout-root `config.local.yaml` is migrated once into the first booting instance's dir, mode `0600` |
| Instance env file | n/a | `$STATE/<instance>/env` | auto-seeded on first start when required auth/encryption is enabled, mode `0600` (see below) |

`$STATE` is `$LOOP_LORE_STATE_DIR`, else `$XDG_STATE_HOME/loop-lore`, else
`~/.local/state/loop-lore`. `<instance>` is `$LOOP_LORE_INSTANCE`, else
`port-$PORT`, else `default` — two instances on different ports (or with
different names) never share a sqlite file. Two writers on one file stay
forbidden: the boot `INSTANCE_COUNT` guard (postgres required for real
multi-writer) is unchanged, and `getDatabase()` throws when the resolved path
changes under a live singleton instead of silently serving the wrong file.

`config.db.sqliteFilename` is documented as ignored because the runtime never
read it — wiring the config loader into the DB singleton would risk import
cycles for a knob that never took effect. Use `LOOP_LORE_DB_PATH`.

## `--instance <name>`

Explicit instance selection: `lolo --instance <name> …`,
`loop-lore-lsp --instance <name> --stdio`, or `bun run src/server/index.ts
`--instance <name>` serve `$STATE/<name>/` with byte-identical structure
(`loop-lore.db`, `uploads/`, `certs/`, `backups/`, `env`, per-instance build `assets/` siblings;
`LOOP_LORE_ASSET_OUTPUT_DIR` overrides the asset output root). The flag wins over
`LOOP_LORE_INSTANCE` env (explicit > env); with neither, the default chain
applies (`$LOOP_LORE_INSTANCE`, else `port-$PORT`, else `default`) and paths
are unchanged. Bad names (`../`, empty, flag-like) fail loud at boot — never
silently remapped.

## Migration (docs only, no auto-migration)

If a legacy repo-local `packages/core/loop-lore-data/loop-lore.db` exists,
the server logs a one-per-process warning with the exact move:

```sh
cp -a packages/core/loop-lore-data/loop-lore.db \
  "$XDG_STATE_HOME/loop-lore/<instance>/loop-lore.db"
# verify the app boots on the new path, then remove the legacy copy
```

Uploads move the same way (`uploads/` under the legacy dir to
`$STATE/<instance>/uploads/`); backups under the instance dir
(`<state>/<instance>/backups/`) keep working via `LOOP_LORE_BACKUP_DIR`.
Config-file ports without a matching
`PORT` env or `LOOP_LORE_INSTANCE` share the `default` instance dir — set
`LOOP_LORE_INSTANCE` for a stable name.

## Session cookies on one host

Cookies are keyed by name, domain and path — **not by port**. A named instance
(`LOOP_LORE_INSTANCE=<slug>` or `--instance <slug>`) therefore emits its auth
cookie as `ll_token_<slug>`; the default instance keeps `ll_token`. All read
paths resolve the same name, so two local servers no longer overwrite each
other's sessions. CSRF tokens are bound to `<slug>::<session>` for named
instances (the default keeps its historical binding), so a token minted by one
instance cannot verify on its sibling even when both share a cookie jar. The
CSRF cookie keeps its canonical `csrf_token` name, which browser and CLI
clients already discover; its value is instance-scoped. Use distinct hostnames
as well when a browser workflow needs two simultaneous sessions.


## `config.local.yaml` is checkout-shared

`config.local.yaml` is read from the checkout root, not from an instance dir.
Two instances launched from the same checkout share its values (including
`server.port` and secrets). Keep per-instance values in `PORT`,
`LOOP_LORE_INSTANCE` and the env secrets instead; use a separate checkout when
the config files themselves must differ.

## First-boot secrets are instance-scoped

Generated PII secrets live in `$STATE/<instance>/config.local.yaml` (mode
`0600`), not at the checkout root. On first boot a legacy checkout-level
`config.local.yaml` is moved into that instance's dir once and the move is
logged; an existing instance file is never overwritten, and other instances
generate distinct secrets. `NODE_ENV=development` and any operator-owned
config file still skip promotion entirely.

## Seeded instance `env` file

On first start, `$STATE/<instance>/env` (dotenv-style `KEY=VALUE`, mode
`0600`, directory `0700`) is auto-seeded for strictly required values that have
no default and would otherwise block boot or leave the instance without an
admin:

- When required auth is on (`AUTH_REQUIRED=true` or `auth.required=true`):
  `AUTH_JWT_SECRET`, `AUTH_CSRF_SECRET`, `AUTH_ADMIN_USERNAME` (`admin`), and
  `AUTH_ADMIN_PASSWORD` (generated, never logged).
- When encryption is required (`ENCRYPTION_REQUIRED=true` or
  `encryption.required=true`): `SERVER_ENCRYPTION_KEY`, unless
  `encryption.serverEncryptionKey` is already configured (an operator key is
  never replaced).

Precedence for the seeded keys: explicit process env > config-file values >
the instance `env` file > defaults. Seeding only fills gaps:

- Process env and config-file values win; a key already set there is skipped.
- Non-blank file values for required keys are adopted into `process.env`
  before environment overrides are applied, but only when neither process env
  nor config provides the key. For the rest of that boot they behave like
  explicit process env, so a re-boot reuses the file instead of regenerating
  secrets and the value reaches `config.*` on the same boot.
- Existing non-blank keys in the file are never overwritten; other lines stay
  intact. A blank value for a required key (`KEY=`, `export KEY=`, or
  `KEY=""`/`KEY=''`) is replaced in place, and keys not present at all are
  appended under a `# auto-seeded` block. If a key appears more than once, the
  first occurrence wins in the loader, and the seeder does not rewrite a blank
  duplicate when a non-blank occurrence exists.
- Idempotent: a re-boot with all required keys present writes nothing; the
  file stays byte-identical.
- The first generation of the file logs a warning naming the file path and the
  seeded key names — never the values. The generated admin password must be
  read from the mode-`0600` file.
- `AUTH_REQUIRED` itself is **never auto-set**: the operator must opt into
  required auth via env or config. Solo mode (`auth.required=false`) seeds no
  admin credentials or JWT secret.
- Ephemeral port-0 (no stable instance slug) and read-only callers
  (`skipFirstBootPromotion=true`) skip seeding entirely.
- The file is loaded into `process.env` before runtime path resolution, so a
  `LOOP_LORE_INSTANCE` entry there can change the instance used for later path
  resolution. Do not pin the instance in this file (the seeder never writes
  it); pin it via process env or `--instance`.

## State folder backups

State folders can be orphaned without being deleted. A previous instance dir
(`$STATE/<instance>/` with its DB, uploads, certs, `backups/`,
`config.local.yaml`, `env`) is protected by a best-effort state-folder snapshot
before the runtime switches to a new location.

### Orphaning triggers

- **Instance-slug change:** `LOOP_LORE_INSTANCE`, `--instance`, `server.port`
  / `PORT`, or `server.host` / `HOST` resolves to a different slug.
- **State-root change:** `LOOP_LORE_STATE_DIR` or `XDG_STATE_HOME` points
  somewhere new; the old root's instance dirs are no longer found.
- **Ephemeral port-0:** no stable slug exists; no state dir is created and no
  backup is taken.
- **Legacy `config.local.yaml` rename migration:** the checkout-level source
  file moves into the instance dir, leaving the old path empty.

### Snapshot location, contents, and retention

- **Location:** `$STATE/backups/<instance-slug>-<timestamp>/` (plain directory
  tree, no tar/compression tooling dependency). Timestamps are ISO-8601 with
  `:` and `.` replaced by `-`; a same-millisecond collision gets a `-001`
  suffix. State-folder backups are distinct from the DB backups under
  `LOOP_LORE_BACKUP_DIR`.
- **Trigger:** a slug change is detected by comparing the resolved slug with
  the persisted `.last-slug` marker at the state root. That marker is the only
  slug marker (the undotted `last-slug` no longer exists) and is written
  atomically with mode `0600` via a `.tmp` file and rename. `loadConfig` calls
  `backupStateBeforeSlugChange` exactly once per boot (skipped entirely when
  `skipFirstBootPromotion` is set). On first boot the marker is written with
  no backup; on mismatch the previous instance dir is snapshotted before the
  new dir is used and the marker is updated (even if the snapshot returned
  `null`, a warning is logged). State-root changes are not auto-detected (the
  marker lives at the old root, so a new root's first boot just writes its
  marker) — take an explicit snapshot before moving the state root.
- **Contents:** the whole instance dir — SQLite DB plus `-wal`/`-shm`, uploads,
  TLS `certs/`, `config.local.yaml`, `env`. `.lock`, `.claim`, and `.tmp`
  files are excluded. Snapshots are written to a temporary dir and atomically
  renamed into place so a crash cannot leave a torn snapshot.
- **Concurrency claim:** before copying, a snapshot takes
  `$STATE/backups/.<slug>.claim` with `O_EXCL` (mode `0600`) and writes its
  owner pid into it. A concurrent snapshot that loses the claim skips
  immediately with a warning naming the claim (`state backup for <slug>
  skipped: another instance holds the backup claim; continuing`), creates no
  backup, and returns `null` — it never blocks boot or waits. A claim naming
  a live pid is never reclaimed, however old it is (a copy can legitimately
  run past `BACKUP_STALE_CLAIM_MS`); a claim naming a dead pid, or a legacy
  zero-byte regular-file (not a symlink) claim older than
  `BACKUP_STALE_CLAIM_MS` (5000 ms), is unlinked and the acquisition is
  retried once. The claim is removed in a `finally` block, and only when it
  still names the removing process's pid. While a snapshot owner is alive,
  a second snapshot for the same slug therefore cannot also proceed; the
  fail-safe opposite (an unrelated process later recycling a dead owner's
  pid) blocks snapshots with the skip warning until that process exits,
  rather than producing duplicates.
- **Retention:** the last 3 backups per instance slug are kept by default
  (`keep` option overrides, clamped to at least 1); the oldest is rotated out
  on each new snapshot. Retention runs after the new snapshot is in place and
  is wrapped in a catch: a retention failure (for example, a failed delete)
  leaves the new snapshot intact and still returns its path. Slug matching is
  exact (escaped), so `alpha` retention never touches backups of `alpha-2`.
- **Unchanged-skip:** if the instance dir signature (file count, total size,
  newest mtime of the copied set) matches the signature stored beside the
  latest snapshot for that slug (in `$STATE/backups/.<slug>.sig`), no new
  snapshot is created and the existing path is returned. The claim is still
  acquired and released around the check.
- **Best-effort:** copy failures, claim contention, and other snapshot errors
  return `null`/log a warning and never block boot.


### `lolo state` backup and restore CLI

Local operator commands — no server boot, API base, token, or network; paths
come from the shared state-dir resolvers. `--instance` is the existing global
CLI option rather than a `state`-subcommand option. Both subcommands load
config with `skipFirstBootPromotion: true`, so first-boot env seeding and
slug-change backups never write into an instance dir before backup/restore
dispatch.

- `lolo state backup [--instance <slug>] [--json]` snapshots the current
  instance dir (or the `--instance` slug override) into
  `$STATE/backups/` and prints the backup path.
- `lolo state restore <backup> [--force] [--instance <slug>] [--json]` copies
  a backup into the target instance dir. `<backup>` may be an absolute path or
  a backup directory name resolved under `$STATE/backups/` (a relative name
  that escapes that dir, or any `.tmp`-suffixed partial snapshot, is
  refused); the backup must exist and be a directory. The target defaults to the resolved instance dir
  (`--instance` applied globally, else `LOOP_LORE_INSTANCE`, else the
  port/host-derived slug) and `--instance` overrides it.
- A non-empty target is refused unless `--force` is passed; the refusal
  message reads `target instance dir is not empty: <dir> (pass --force to
  overwrite)`. With `--force`, the backup tree is copied into the target
  recursively (existing files are overwritten; unrelated files already in the
  target are left in place, not deleted). A missing or empty target is
  populated directly without `--force`.
- Exit codes: `0` on success; `1` on any failure (missing backup, non-directory
  backup, refused non-empty target, claim contention or other backup failure,
  copy failure). Failures print `error: <message>` to stderr; `--json` prints a
  one-line `{ "data": { "backup": "<path>", "target": "<path>" } }` envelope on
  success or `{ "error": "<message>" }` on failure. Human success output is
  `Backup written: <backup>` or `Restored <backup> -> <target>`. Invalid CLI
  syntax is rejected by the argument parser (exit `2`).
- Restore is an explicit operator action and is never automatic on boot.
  The underlying API (`restoreStateDir(backup, target, { force })`/
  `snapshot(instanceDir, stateRoot, slug, options)`) remains available to
  callers with the same refusal semantics.

### Pin `LOOP_LORE_INSTANCE`

Set a stable `LOOP_LORE_INSTANCE=<name>` (or `--instance <name>`) per
deployment — in service units and containers — rather than relying on the
`port-$PORT` fallback. Changing `PORT`, `HOST`, or `XDG_STATE_HOME` with a
pinned instance keeps resolving to the same state folder and avoids orphaned
dirs and slug-change backups.
