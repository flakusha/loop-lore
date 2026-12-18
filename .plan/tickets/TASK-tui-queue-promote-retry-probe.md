<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: TUI queue promote/retry operations (verify-first probe)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** stale state, verification owed

**Summary:**

Verify-first ticket: the premise is that the TUI queue surface lacks promote/retry operations and has thin enqueue-field richness, but that premise is unverified. AC1 verifies the current TUI queue operations surface and records evidence in this ticket; implementation scope is gated on that result, so do not build promote/retry UI until the probe lands here.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (TUI queue promote/retry API + TUI enqueue-field richness, unverified) citing FOLLOWUPS-research-1216.md S1. Related DONE legs not to refile: queue priority edit/interrupt/runs and queue status filters (FOLLOWUPS-hier-1216.md S2 DONE), web queue parity + TUI exact priority on wire (`ea9e6edd6`).

**Acceptance Criteria:**

- [ ] AC1 (verify first): current TUI queue operations surface inventoried (which of promote/retry/enqueue fields exist today, with file/line evidence) and the evidence recorded in this ticket
- [ ] Scope gated on AC1: build list narrowed to the operations/fields the probe shows are actually missing; anything already present is dropped from scope here
- [ ] Missing TUI queue promote operation wired to the existing queue API (only if AC1 confirms it is missing)
- [ ] Missing TUI queue retry operation wired to the existing queue API (only if AC1 confirms it is missing)
- [ ] Enqueue-field richness gaps from AC1 addressed (only confirmed gaps)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: ae8f13e
