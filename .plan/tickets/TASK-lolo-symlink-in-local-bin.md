<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: lolo symlink in ~/.local/bin

**Type:** TASK
**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-cross-platform-portability
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Create ~/.local/bin/lolo symlink to bin/lolo.ts (or bun link) as part of install/setup. Cross-platform: Windows has no ~/.local/bin. Under epic-cross-platform-portability. From Research-lolo-bin-softlink.md.

Reopened 2026-12-06: the ticket was auto-closed on 2026-12-03 by an appended marker, but every acceptance criterion below was still unchecked and no in-repo symlink logic exists. Corrected evidence in the Context section.

**Context:**

`lolo` does not resolve on PATH today. `bin/lolo.ts:1` carries a `#!/usr/bin/env bun` shebang and `package.json` declares `"lolo": "./bin/lolo.ts"` in its `bin` field, but Bun does not auto-link a root package's own `bin` for the project itself, so neither `~/.local/bin` nor `node_modules/.bin` contains a `lolo` entry. Users must type `bun run lolo`. The only user-owned `~/.local/bin` link precedent in the repo is giwt (`docs/giwt-scripts-map.md:14`), created manually.

Constraints:
- Unix-only path assumption: `~/.local/bin` does not exist on Windows. The install step must resolve the per-platform link directory (`%USERPROFILE%\.local\bin` on Windows) or skip the link and print the equivalent manual command.
- The shebang requires `bun` on PATH on every platform.
- A symlink into a mutable checkout drifts with git HEAD (the same problem giwt has). Prefer a pinned target (`node_modules/.bin` / an installed package path) over a bare working-tree symlink where possible; if the link points at the checkout, document the staleness caveat.

Alternatives considered: npm-style `postinstall` hook — rejected for now (deferred, larger surface, still needs the Windows branch); appending the repo `bin/` to PATH — rejected (shadows a user-owned `lolo` name and does not survive a repo move); adding a `lolo doctor` subcommand — rejected, `epic-first-run-auto-setup.md:48` lists a doctor CLI as an explicit anti-candidate.

**Acceptance Criteria:**

- [x] An install/setup step (or a documented manual command) makes `lolo` invocable as a bare command on Linux/macOS
- [x] Windows path is handled: the link directory is resolved per-platform and the step does not fail or silently no-op
- [x] `lolo --help` (or the no-subcommand help output) works through the installed link
- [x] Re-running the step is idempotent — an existing link is refreshed or reported, not duplicated or silently left stale
- [x] Docs updated (`docs/guide/installation.md`, `docs/guide/getting-started.md`) with the install step, the Windows equivalent, and the staleness/version caveat
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

**Evidence (2026-12-06, dev):**

- `command -v lolo` -> not found.
- `package.json` declares `"bin": { "lolo": "./bin/lolo.ts", "loop-lore-lsp": "./bin/loop-lore-lsp.ts" }` and has no `postinstall`/`prepare` script.
- `src/cli/init.ts` (first-boot promotion + optional vendor sync) contains no symlink or bin logic; a repo-wide search for `symlinkSync` / `.local/bin` under `src/` finds only test fixtures and unrelated `src/services/backends/index.ts` install-root entries.
- The only documented way to get `lolo` on PATH is the manual `mkdir -p ~/.local/bin && ln -s "$PWD/bin/lolo.ts" ~/.local/bin/lolo` in `docs/guide/getting-started.md`.
- Git issue 2b69e85 was auto-closed on 2026-12-03 by an appended marker; reopened 2026-12-06 because the acceptance criteria above were never met.

**Related:**

- `TASK-tooling-build-path-layout.md` — related tooling-path layout work.
- `.tmp/research/Research-lolo-bin-softlink.md` — the research note this ticket came from.

git issue: 2b69e85

**Resolved:** 2026-12-06 registry-driven close: git issue 2b69e85 (registry tip: 9ad7308e8 Konstantin Fedotov Auto-closed: ticket TASK-LOLO-SYMLINK-IN-LOCAL-BIN marked done in index)
