<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: quest engine processEvent has zero production callers

**Status:** In Progress
**Priority:** high
**Effort:** Medium

**Summary:** Quest engine processEvent has zero production callers; no offered/accept/giver flow.
**Context:** Filed by Lane A per .tmp/research/rpg-gap-*-2026-12-20.md; Lane B implements quest wiring in shared tree rpg-blocks-play-1220.
**Acceptance Criteria:** processEvent called from production path; offered/accept/giver transitions exist and tested by Lane B.
**Caveats:** TOCTOU: state transitions atomic; security: actor-scoped; authorization: chat participants; parallelism: shared worktree; partial failure: idempotent per event id; rollback: revert Lane B commits; stale state: none; data races: concurrent turns; idempotency: dedupe by event id; observability: quest event log.
