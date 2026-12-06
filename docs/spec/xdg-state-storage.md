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
(`loop-lore.db`, `uploads/`, `certs/`, `backups/`, per-instance build `assets/` siblings;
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
