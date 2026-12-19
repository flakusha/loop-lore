<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Companion safety telemetry opt in

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-analytics-observability

**Summary:** Opt-in personalized-claim event taxonomy, retention-bounded, no content payloads, admin toggle.
**Context:** XG-28 (2026-12-13 duplicate check); gate: privacy sign-off.
**Acceptance Criteria:** Opt-in taxonomy, retention cap, no payloads, admin toggle.

## Summary

Add an opt-in personalized-claim event taxonomy that is retention-bounded, carries no content payloads, and has an admin toggle. The input/output safety scoring ticket is not an owner. This is XG-28 from the 2026-12-13 duplicate check.

## Context

Under epic-analytics-observability (or epic-observability-telemetry). Decision gate is privacy sign-off, recorded verbatim below.

## Acceptance Criteria

- [ ] Opt-in personalized-claim event taxonomy added.
- [ ] Retention-bounded; no content payloads emitted.
- [ ] Admin toggle for opt-in/opt-out.
- [ ] Input/output safety scoring ticket explicitly not an owner.

## Cross-links

- none (input/output safety scoring ticket is not an owner)

## Open Questions

**Caveats:** **yes** — privacy sign-off. Hazards: privacy boundary requires sign-off before implementation; default off; no content payloads is a hard invariant; retention-bounded; observable via emitted-event schema tests.

