<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: TUI JSONL log file is never created at startup

**Status:** In Progress
**Priority:** low
**Effort:** Small
**Epic:** epic-terminal-ui
**Tags:** tui, logging
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The TUI resolves a structured-log path (`<instanceDir>`/logs/tui.jsonl) and hands it to the logger, but the file never appears at startup: the JSONL file transport creates its directory and file lazily on the first write, and nothing is written at the configured warn level during a normal TUI start. A failed or unconfigured TUI run therefore leaves no log to inspect.

**Context:**

Observed on the integration branch at the time of filing:

- `src/tui/app.ts:79-81` - `tuiLogPath()` resolves `path.join(resolveInstanceDir(), "logs", "tui.jsonl")`.
- `src/tui/app.ts:503-504` - the TUI logger is created with `{ level: "warn", console: false, jsonlPath: tuiLogPath() }`.
- `packages/core/src/logger/transports/file.ts:71-86` - `writeLocked` does `mkdir(dirname(activePath), { recursive: true })` + `appendFile`, but only when an entry is actually written; nothing creates the file at construction time.
- The only startup-time log call in the TUI is `getLogger().warn("tui: failed to load config...")` on a config-load failure.

Consequence: the path is resolved and configured, but a normal TUI start writes nothing at `warn` level, so neither `logs/` nor `logs/tui.jsonl` ever appears. There is no log to inspect after a failed or misconfigured TUI run, and the startup readiness checks do not report the missing file.

Constraints:

- The log must stay inside the instance directory (`resolveInstanceDir()`), not the process CWD.
- Creating the file eagerly must not change logger behaviour for the normal case (no spurious entries, no lost entries).

Alternatives considered:

- Log an unconditional startup entry at `info` - rejected on its own, it pollutes the log and still depends on level configuration.
- Have the startup readiness checks assert the file exists - rejected, it only reports the problem, it does not make the log usable.

**Acceptance Criteria:**

- [x] After a TUI start, `<instanceDir>/logs/tui.jsonl` exists (and `logs/` is created) without any error-level log being emitted
- [x] The path stays inside the instance directory, not the process CWD
- [x] Normal TUI start writes no spurious log entries
- [x] The startup readiness checks report the TUI log path, and report it as missing when it is absent
- [x] A test covers the eager creation

**Related:**

- `TASK-tui-hardcoded-keymap-logging-runs-limit.md` — owns the config classification of the TUI log path/level/console mode; this ticket owns the file actually existing.
- `BUG-async-spill-and-tui-logs-are-cwd-relative-so-local-instances.md` — Done; moved the log paths into the instance directory, which is the path this ticket builds on.
- `.tmp/research/startup-doctor-2026-12-05.md` finding m7.

git issue: c375a94
