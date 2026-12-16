<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Docs rust and config schema on build

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-docs-reconciliation
**Tags:** docs
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 5, P3).

Problem/Evidence:

- Rust docs are not built: no `docs:rust` leg (`cargo doc -p loop-lore-native -p loop-lore-egui --no-deps`) in `docs:build`/CI.
- Optional leg: `config:generate-schema` JSON schemas are not emitted into `docs/reference/` with a sidebar entry.

**Acceptance Criteria:**

- [ ] `docs:rust` (`cargo doc -p loop-lore-native -p loop-lore-egui --no-deps`) wired into `docs:build`/CI.
- [ ] Optional leg decided: `config:generate-schema` JSON schemas emitted into `docs/reference/` plus sidebar entry, or explicitly deferred here.

git issue: 189638d
