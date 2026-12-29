<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Migrate runtime state root to XDG state-home with per-instance subdirectories

**Status:** Done
**Status Note:** [2026-12-29] test-env audit + operator-guide guard/env-file sections closed in worktree next-cycle-1229c (docs commit carrying this ticket; lands on dev via finalize) — see Resolution.
**Priority:** high
**Effort:** Large
**Epic:** epic-multi-instance-reconciliation
**Tags:** instance, xdg, state-dir, data-dir, migration, packaging
Evidence note: see Reconciliation note at end of file.
**Caveats:** default-path change relocates existing installs, sqlite single-writer constraint, windows path shapes

**Summary:**

Move the runtime state root out of the checkout (`DATA_DIR`, today the in-checkout loop-lore-data directory) to the XDG state home — `LOOP_LORE_STATE_DIR` else `XDG_STATE_HOME`-suffixed loop-lore else `~/.local/state/loop-lore` — with one subdirectory per instance. No silent data moves: if a legacy in-tree database exists and the new location is empty, log a `MOVE YOUR DATA` notice with the exact copy command and keep the legacy path readable for one release.

Explicitly NOT building:

- Automatic migration of legacy databases into the new location.
- Config-file state roots (`XDG_CONFIG_HOME` handling is a separate question, out of scope).
- Multi-writer SQLite support — the `INSTANCE_COUNT>1` boot guard and the Postgres requirement stay.

**Context:**

Today `DATA_DIR` is a compile-time in-checkout constant, re-exported by the src config barrel. Everything derives from it: live DB (`LOOP_LORE_DB_PATH` else the `loop-lore.db` file under it), config default (DB filename under `DATA_DIR`), gallery/assets (uploads dir under `DATA_DIR`), TLS certs (certs dir under `DATA_DIR`), DB backups (sibling backup dir). The data dir is gitignored but in-tree, so `git clean -fdx` and repo deletion destroy user data. Note `getDatabase()` reads env plus `DATA_DIR` directly and ignores `config.db.sqliteFilename` — that knob may be decorative (research open question 1).

Implement in one place: the `DATA_DIR` constant becomes `process.env.LOOP_LORE_STATE_DIR`, else XDG state-home suffixed with loop-lore, else `~/.local/state/loop-lore`.

Precedence stays: `LOOP_LORE_DB_PATH` > `config.db.sqliteFilename` > new default; same pattern for `ASSETS_UPLOAD_DIR`. `LOOP_LORE_STATE_DIR` is the escape hatch for tests and packaging and overrides everything.


git issue: 1d36456

Per-instance: state-root plus instance-name, where instance-name = `LOOP_LORE_INSTANCE` else `port-<server.port>` else `default`. Never two writers on one sqlite file. Multi-instance matrix: same-port instances still collide on bind (good); different-port instances separate automatically; `INSTANCE_COUNT>1` plus sqlite still boot-throws; NFS/EFS sqlite warning unchanged — XDG is usually local disk, which fixes the common case.

NEVER move into state-home: repo-tracked migration sources, seed scripts, `.tmp` scratch, generated compressed static assets, config and env files.

Open questions for the operator (research section 5): which knob is authoritative (`getDatabase()` vs config); instance slug source — port-derived (auto, renames on port change) vs config instance name (stable, new knob); one-release legacy fallback window vs hard cutover with a boot error pointing at the old path.

**Acceptance Criteria:**

- [ ] Default state root is the XDG state-home loop-lore dir, falling back to `~/.local/state/loop-lore` when `XDG_STATE_HOME` is unset.
- [ ] `LOOP_LORE_STATE_DIR` overrides the whole root (tests, packaging).
- [ ] Per-instance subdirectory with instance-name = `LOOP_LORE_INSTANCE` else `port-<server.port>` else `default`.
- [ ] Precedence preserved: `LOOP_LORE_DB_PATH` > `config.db.sqliteFilename` > new default (same for `ASSETS_UPLOAD_DIR`).
- [ ] No silent moves: legacy in-tree DB plus empty new path logs a `MOVE YOUR DATA` notice with the exact copy command; legacy stays readable with a deprecation warning for one release.
- [ ] `git clean -fdx` no longer deletes user data (state lives outside the checkout).
- [ ] Migrations, seed scripts, `.tmp` scratch, generated static assets, and config files are NOT moved into state-home.
- [x] The operator guide documents the new locations, the env knobs, and the legacy copy-over procedure.
- [x] Tests passing, documentation updated.

## Reconciliation note (2026-12-24, W1-6)

Status actualized to `Done (landed 274411a8f)`: the SHA is a verified dev ancestor and the header lagged the landing. The AC checkboxes above predate the landing and were not re-audited in this pass.

## Resolution (2026-12-29, lane G closeout)

Slices 3-4 of the XDG state-protection plan (`.tmp/intercom/PLAN-xdg-state-protection-2026-12-29.md`) closed in worktree `next-cycle-1229c`:

- **Test env-mutation audit (slice 3): no offenders.** Every test that deletes, clears, or reassigns `LOOP_LORE_STATE_DIR` / `LOOP_LORE_SPILL_DIR` already follows the save/restore contract (`beforeEach` save + `afterEach`/`finally` restore, or an explicit env object passed to the code under test): `src/async/spill.test.ts`, `offload.test.ts` (child env only, sandboxed via `LOOP_LORE_STATE_DIR`), `offload-daemon.test.ts`, `src/db/xdg-state-paths.test.ts`, `backup-instance.test.ts`, `reinit-archive.test.ts`, `src/harness/exec-log.test.ts`, `packages/core/src/config/load.test.ts`, `first-boot.test.ts`, `instance-env.test.ts`, `instance-env-seed.test.ts`, `instance-flag.test.ts`, `cert.test.ts`, `src/federation/storage-reconcile.test.ts`, `src/federation/storage-quota.test.ts`, `src/routes/liveness.test.ts`, `src/routes/setup/checks.test.ts`, `src/routes/messages/command.test.ts`, `src/server/startup-checks.test.ts`, `packages/assets/src/assets/service/file-system.test.ts`, `src/integrations/harness/dispatch.test.ts`, `src/integrations/harness/thread-principal.test.ts`, the `src/cli` suites (`state`, `login`, `harness`, `byok`, `admin`), `src/auth/session-token.test.ts`, `src/integrity/integrity.test.ts`, `src/tui/app.test.ts`. No test writes into the real `~/.local/state/loop-lore` default (only pure `resolveStateRoot` assertions read it as a string). No production behavior changed.
- **Docs (slice 4):** `docs/guide/state-and-instances.md` gained "State-dir guard" (test preload redirect, hard-failing guard test, warning-only runtime fallback for protected system dirs) and "Per-instance env file" (seeding, unset-only loading, per-instance `LOOP_LORE_STATE_DIR` / `LOOP_LORE_SPILL_DIR`).
- **Verification:** `bun test` over the nine audited/guard files: 243 pass / 0 fail, including `src/config/state-dir-guard.test.ts` (isolation holds).
