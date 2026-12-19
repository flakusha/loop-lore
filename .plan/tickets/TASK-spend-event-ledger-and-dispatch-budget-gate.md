<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Spend event ledger and dispatch budget gate

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-api-governance

**Summary:** Spend-event table + dispatch budget gate beside rate-limiting policies, fail-closed on exhaustion.
**Context:** XG-10 (2026-12-13 duplicate check); attribution-vs-billing gate recorded in caveats.
**Acceptance Criteria:** Ledger table, budget gate, fail-closed tests, BUG + cost/usage cross-links.

## Summary

Add a spend-event table and a dispatch budget gate beside the rate-limiting policies, with fail-closed exhaustion tests. Cross-link the BUG and cost/usage tickets; do not re-fix negative costs. This is XG-10 from the 2026-12-13 duplicate check.

## Context

Under epic-api-governance. Attribution-versus-real-billing is recorded verbatim in the caveats below as the decision gate from the duplicate-check research.

## Acceptance Criteria

- [ ] Spend-event table added with migration and generated schema artifacts.
- [ ] Dispatch budget gate added beside existing rate-limiting policies.
- [ ] Fail-closed behaviour on budget exhaustion, covered by tests.
- [ ] BUG and cost/usage tickets cross-linked.
- [ ] No negative-cost re-fix in this ticket.

## Open Questions

**Caveats:** **yes** — attribution vs real billing recorded in AC preamble. Hazards: budget gate is on a request/dispatch boundary (TOCTOU between check and dispatch — use a shared gate); fail-closed on partial failure; idempotent spend-event writes; no rollback of already-dispatched work; observable via spend events.

