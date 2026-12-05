<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: XDG legacy-db detection points at a non-legacy path and never fires

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-multi-instance-reconciliation
**Tags:** instance, xdg, data-continuity, legacy, warning
**Caveats:** data-migration risk, false-positive warnings, historical path discovery

**Summary:**

`LEGACY_DATA_DIR` is computed from the location of the compiled module (`packages/core/src/config/state-dir.ts:119-122`), which after the monorepo refactor resolves to `packages/core/loop-lore-data` — a directory that does not exist. The two real historical databases (`<repo>/loop-lore-data/loop-lore.db` and `<repo>/data/loop-lore.db`) are never detected, so an operator with real data boots into an empty instance database with no warning.

Closes finding **F5** (detection points at the new directory, never fires) and finding **F6** (the refactor relocated `DATA_DIR` without migrating the two real historical DBs) from report 01 §(c).

Explicitly NOT building:

- An automatic migration of historical databases into the instance directory.
- A general "scan the filesystem for databases" search.
- A database content-comparison or merge tool.

**Context:**

- `state-dir.ts:119-122`: `CORE_CONFIG_DIR = path.dirname(fileURLToPath(import.meta.url))` and `LEGACY_DATA_DIR = path.resolve(CORE_CONFIG_DIR, "..", "..", "loop-lore-data")`. `CORE_CONFIG_DIR` is `<repo>/packages/core/src/config`, so `LEGACY_DATA_DIR` = `<repo>/packages/core/loop-lore-data` — not the historical location.
- `findLegacyDb` (`state-dir.ts:131-141`) only ever checks that one directory, and `src/db/index.ts:154` is the only caller.
- The real historical locations (report 01 §(b) rows 2-3, the state-location table) are `<repo>/loop-lore-data/loop-lore.db` (4096 B, 0 tables, mtime 2026-11-10) and `<repo>/data/loop-lore.db` (1.5 MB, 89 tables — the one with the operator's real data).
- Consequence: the "legacy database detected" warning never appears, so an operator who ran the app before the XDG landing sees zero users / zero chats / zero assets after the upgrade and concludes the data is gone. Combined with **F12** (`db:reinit`'s cleanup path is dead code) the checkout ends up with three plausible database files and no signal about which one is live.

git issue: 7c111dd


Minimal fix (report 01 §(c) F5): make `LEGACY_DATA_DIR` a **list** of historical locations and have `findLegacyDb` check all of them — one constant becomes `LEGACY_DATA_DIRS: string[]`, one loop. Each candidate that exists but is not the live path is reported with its path and size, so the operator can act.

**Acceptance Criteria:**

- [ ] The historical locations are enumerated from a list, not a single computed constant.
- [ ] Both known historical database locations are in that list.
- [ ] A non-empty historical database at any listed location produces a warning naming the path, so the operator is not silently pointed at an empty database.
- [ ] The live instance database is never reported as "legacy".
- [ ] The operator guide lists the historical locations and what to do with them.
- [ ] Tests passing, documentation updated.
**Resolution:** Already fixed on dev by landing b143e1481.
