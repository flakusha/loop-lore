<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Auto-started servers block on a full stdout/stderr pipe nobody reads

**Status:** Done
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

start-llama.ts:160, start-honkbox.ts:77-81 and start-sd.ts:147 spawn llama-server, honkbox and sd-server with stdout/stderr "pipe" and never read the pipes. Each server logs steadily; once the ~64 KB OS pipe buffer fills, the child blocks on write and the auto-started server freezes minutes after boot while loop-lore believes it is healthy (the health probe only checks HTTP). Observed on dev; surfaced by the 4568b5500 review of tree/nc-comfyui-autostart, which also showed plain inherit is unsafe in TUI mode (the pi-tui renderer paints the process terminal; src/tui/app.ts:350-357 routes ALL logging away from the console because an interleaved write corrupts the paint). Fix = one shared drain-to-logger helper adopted by all four auto-start starters (llama, llama-swap, sd, comfyui), with a >200 KB output regression test.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
**Resolution:** Already fixed on dev by landing 687241c58.
