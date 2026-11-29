<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Config upgrade merge on version bump (defaultsDeep-style)

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

On later boots, add promotion-owned config keys introduced by a newer binary to the existing `config.local.yaml`, preserving operator edits and logging `config upgraded: N keys added`. No-op when current.

**Context:**

Verified against the worktree code, not the original placeholder premise:

- Promotion writer: `packages/core/src/config/load/first-boot.ts:47` (`FIRST_BOOT_FILE`), `:201-218` (`renderFirstBootYaml` writes only generated PII secrets), `:271-311` (O_EXCL claim, 0600 temp, fsync, rename), `:522-563` (promotion skipped when any config file exists). `src/config/load/first-boot.ts` is a one-line re-export shim.
- Load pipeline: `packages/core/src/config/load/load.ts:39-41` starts from `structuredClone(createConfigSchema().defaults)`; `:43-88` deep-merges default/main/domain/local layers in memory; `:129-165` applies env overrides and safety checks. The upgrade runs after promotion and before `validatePiiSafety` (`:166-170`).
- Existing in-memory merge: `packages/core/src/config/load/parse.ts:11-33` (present values win, arrays replaced as whole leaves); file candidates: `packages/core/src/config/load/constants.ts:13-19`.
- No persisted schema-version field exists in `packages/core/src/config/schema*` or `schema-class` (a search for `schemaVersion`/`configVersion`/`version:` found only an unrelated ACP protocol-version comment), so the file's key-set is the source of truth.
- The promoted file is a secrets-only subset, NOT a full defaults snapshot: `TASK-config-init-close-pii-node-env-boot-gate-promote-defaults-to.md:52` records the full-promotion ticket as Wontfix. Comparing it with every binary default would rewrite the file on every boot. Upgrade scope is therefore `PROMOTED_SECRET_PATHS` (`upgrade-config.ts`): a missing promoted key whose value is not already present in the loaded config is the version-bump signal; no missing keys means no-op.
- Rename handling requires an explicit `CONFIG_KEY_MIGRATIONS` entry; the map is empty because no renamed key was verified in shipped history. Unknown keys survive untouched.
- Comment preservation: generic YAML re-serialisation would drop operator comments. New lines are inserted at the end of the containing block (or appended at EOF for an absent top-level key) while all existing lines stay byte-identical; leaf values use `Bun.YAML.stringify`. The atomic writer uses a same-directory temp + fsync + chmod(original mode) + rename, logs failures, and keeps the original file usable.

**Acceptance Criteria:**

- [x] `mergeMissingConfigKeys` adds missing leaf keys without overwriting present values (null, arrays and unknown keys survive) and never mutates inputs — `upgrade-merge.test.ts`.
- [x] An explicit migration map applies before defaults; `CONFIG_KEY_MIGRATIONS` stays empty until a rename is verified — `upgrade-merge.test.ts`.
- [x] `appendMissingYamlKeys` keeps comments and user values byte-identical and yields parseable YAML for nested and top-level additions — `upgrade-merge.test.ts`.
- [x] Boot wiring acts only on a missing promoted key not already supplied in memory; a current file is a no-op with no write and no upgrade log — `upgrade-config.test.ts`.
- [x] `config upgraded: N keys added` includes the added-key count; an injected failed writer leaves the original byte-identical and logs a warning — `upgrade-config.test.ts`.
- [x] The atomic writer preserves mode and uses temp + rename per the promotion convention — `upgrade-config.test.ts`.
- [ ] Full `bun run check` and finalize (owned by the finalize queue, not this lane).

**Status Note:**

Implementation commit `c4623e0b7` (`feat(config): upgrade promoted config keys on version bump`). Design decision: the promoted file owns only generated PII secrets, so upgrade scope is `PROMOTED_SECRET_PATHS` rather than every schema default; the key-set (not a persisted version field) is the trigger, env/operator-supplied values suppress a file add, and comments survive by line insertion instead of re-serialisation. Deliberately not done: full-defaults promotion (its ticket is Wontfix), invented migration entries, git issue state changes, hand-edited `.plan/tickets/index.json`, and finalize.
