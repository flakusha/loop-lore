<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: docs(config): add missing sections to config examples

**Status:** In Progress
**Priority:** low
**Effort:** Medium
**Epic:** epic-auth-config-contracts

**Summary:**

Sources: stream-c #1. Where: configs/config.example.toml:1-348; configs/config.example.yaml:11-249; configs/config.*.example.{toml,yaml}; src/config/schema/config.ts:40-69. Gap: neither the main example configs nor any per-domain example documents observability, idempotency, hooks, cron, seeding, federation, or testing - 7 of 27 sections have zero example coverage, so probe opt-ins, idempotency backend/TTL, and mesh peers are undiscoverable from configs/ alone. Acceptance: commented stanzas with defaults exist for all 7 sections across main + per-domain examples; a drift test asserts every Config key appears in the examples. Priority: low - docs discoverability; no runtime effect. Verified 2026-10-11: frontend covered in both main examples; narrowed to 7 sections.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [ ] Tests passing
- [x] Documentation updated

## Resolution

Landed (wave next-0101e, lane D): commented default stanzas for all 7 sections (`observability`, `idempotency`, `hooks`, `cron`, `seeding`, `federation`, `testing`) appended to both main examples — `configs/config.example.yaml` and `configs/config.example.toml` — with values from live defaults (`packages/core/src/config/schema-class/{observability,idempotency,hooks,seeding,federation}.ts`, `packages/core/src/config/sections/cron.ts:8-18`, `packages/core/src/config/schema/testing.ts:7-18`). Stanzas supported the sibling `docs/spec/terminal-ui.md` refresh (image preview, command history, `/quota` refs corrected against `src/tui/**`).

Deferred: per-domain `config.<section>.example.{yaml,toml}` files for the 7 sections and the every-Config-key drift test — no such test exists on this base (grep `config.example` in `packages/core/src/config` → no matches) and the lane is scoped to the two main examples. Ticket stays In Progress until those land.
