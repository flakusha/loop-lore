<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Probe whether an unscoped `/rtk` can read host paths outside the server cwd

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Acceptance Criteria:** see `## Acceptance Criteria` below.
**Type:** Investigation
**Tags:** harness, external-tools, security, scope
**Epic:** epic-harness-integration
**Related:** TASK-harness-assistant-tool-registry-discovery.md, FEAT-tool-catalog-freeze-and-reroute-map.md, BUG-runexternal-timeout-drops-partial-stdout.md
**Summary:** `/rtk` without `--worktree` runs with no scope and no principal while `/ctx` is refused outright; whether that is an actual host-read escape is UNVERIFIED and depends on how the `rtk` binary treats absolute paths outside the spawn cwd. This ticket is the probe, not the fix.
**Context:** The asymmetry below is verified in source. The escape is not: nothing has been run, and the answer decides whether a BUG should be filed to gate `/rtk` like `/ctx`.

## Verified asymmetry (dev `1479f3324`)

- `src/assistant/commands/external-tools.ts:198-201` — `resolveInvocation` returns `{ ok: true, rtkTool, ctxTool, args, rooted: false }` when no `--worktree` flag is present, so no `scope` and no principal are resolved.
- `src/assistant/commands/external-tools.ts:240-253` — the `/rtk` handler executes with `toolContext(ctx, invocation.scope)` where `invocation.scope` is `undefined`.
- `src/assistant/commands/external-tools.ts:255-263` — the `/ctx` handler refuses entirely when `!invocation.rooted` (HR-7), read-only tools included.
- `src/harness/tool-scope.ts:43-57` — `scopedSpawnOptions` returns the builder options unchanged when the context carries no scope (`:47-48`), so no `cwd` / `allowedRoot` override is applied.
- `src/harness/external-tools-spawn.ts:117-137` — `runExternal` spawns at `options.cwd ?? process.cwd()` and only calls `resolveWithinScope` when `allowedRoot !== undefined` (`:128-137`), so an unscoped `/rtk` runs with the server process cwd and no root confinement.

## Unverified

Whether `rtk read <absolute path outside cwd>` (or an equivalent read-class subcommand) actually returns host content in that unscoped configuration. The binary may confine itself, may refuse absolute paths, or may read anything the server process can read. No probe has been run.

## Acceptance Criteria

- [ ] Spawn the vendored `rtk` through the same argv path `rtk_run` uses, under an unscoped tool context (no `--worktree`), with `rtk read` on an absolute path outside the server cwd, and record verbatim whether file content is returned.
- [ ] Repeat with a relative `../` escape path and with the other read-class subcommands (`rtk grep`, `rtk ls`) so the surface is covered, recording each result.
- [ ] Record the binary path, version and exact argv used, so the result is reproducible.
- [ ] Decision rule: if any read outside the server cwd returns content, file a BUG to gate `/rtk` exactly like `/ctx` (refuse when `!invocation.rooted`, or require a resolved worktree root); if every out-of-root read is refused by the binary itself, record that evidence here and close this ticket.
- [ ] No source change in this ticket — probe and verdict only.

**Caveats:** The escape is unverified — do not change gating or file a BUG on the asymmetry alone. The probe must not be run against a path containing real secrets; use a fixture file outside the repo. `/rtk` is opt-in behind the external-tools flag, so the finding must state whether the flag was on for the probe.