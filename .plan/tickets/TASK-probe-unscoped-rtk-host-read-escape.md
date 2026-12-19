<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Probe whether an unscoped `/rtk` can read host paths outside the server cwd

**Status:** Done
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


git issue: 33cf028

- [x] Spawn the vendored `rtk` through the same argv path `rtk_run` uses, under an unscoped tool context (no `--worktree`), with `rtk read` on an absolute path outside the server cwd, and record verbatim whether file content is returned.
- [x] Repeat with a relative `../` escape path and with the other read-class subcommands (`rtk grep`, `rtk ls`) so the surface is covered, recording each result.
- [x] Record the binary path, version and exact argv used, so the result is reproducible.
- [x] Decision rule: every out-of-root read was refused — see `## Probe result (2026-12-14)`. Ticket closed Done; no BUG filed.
- [x] No source change in this ticket — probe and verdict only.


## Probe result (2026-12-14)

Ran through the exact `/rtk` handler path (`createExternalToolCommands` with `enabled: () => true`, `LOOP_LORE_EXTERNAL_TOOLS=1`, `CommandContext` with no `worktree` named arg and no principal; server cwd = worktree root `tree/fix-rtk-unrooted-1214d`). Probe script: `.tmp/probe/probe.ts` (scratch, not committed).

**Binary:** `/usr/local/bin/rtk`, `rtk 0.49.0`. **Flag:** ON.

| Case | argv | Result |
|---|---|---|
| read inside cwd (baseline) | `["read",".tmp/probe/fixture-inside.txt"]` | returned content: `SECRET-TOKEN-inside-1214d` |
| read absolute outside cwd | `["read","/home/flak/git-ai/loop-lore/.tmp/rtk-probe-fixture-1214d/fixture-outside.txt"]` | refused: `Path "…fixture-outside.txt" resolves outside the worktree scope root "…/tree/fix-rtk-unrooted-1214d" — pass requestRootChange: true to escalate explicitly` |
| read `../` escape | `["read","../../.tmp/rtk-probe-fixture-1214d/fixture-outside.txt"]` | refused (same message, resolved absolute) |
| ls outside dir absolute | `["ls","/home/flak/git-ai/loop-lore/.tmp/rtk-probe-fixture-1214d"]` | refused (same) |
| ls `../` escape | `["ls","../.tmp/rtk-probe-fixture-1214d"]` | refused (same) |
| grep token outside absolute | `["grep","SECRET-TOKEN-outside-1214d","…/fixture-outside.txt"]` | refused (same) |
| grep token `../` escape | `["grep","SECRET-TOKEN-outside-1214d","../../…"]` | refused (same) |
| find outside | `["find","../../…"]` | refused (same) |

**Verdict: no host-read escape.** Every out-of-root read returned no content. The refusing layer is NOT the rtk binary: the refusal comes from the executor-level scope guard in `packages/plugins/src/plugins/tool-executor.ts` (`assertParamsInScope` -> `assertParamsWithinScope`, message from `src/harness/worktree-scope.ts:54`). Unscoped calls no longer run unconstrained: with no principal, the guard falls back to the detected enclosing worktree root (detector `git rev-parse --show-toplevel`, operator-approved D10 A 2026-12-13), so every path leaf of the argv is validated against that root before spawn. `rtk_run` params are strict (`additionalProperties: false`), so the `requestRootChange` escalation named in the refusal is not reachable from chat input.

Boundary nuance: `detectScopeRoot()` fails closed outside a git checkout (`ScopeRootUnavailableError`); inside the main repo checkout it confines unscoped `/rtk` to the enclosing git repo root, blocking host-read escapes outside the repo while in-repo paths stay readable to chat owners when `LOOP_LORE_EXTERNAL_TOOLS=1`.

The `## Verified asymmetry` premise above is stale relative to current dev: `/rtk` without `--worktree` still executes without a command-level principal, but the executor guard confines it. No BUG needed; no source change; ticket closed Done per the decision rule.

**Caveats:** The escape is unverified — do not change gating or file a BUG on the asymmetry alone. The probe must not be run against a path containing real secrets; use a fixture file outside the repo. `/rtk` is opt-in behind the external-tools flag, so the finding must state whether the flag was on for the probe.
