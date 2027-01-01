<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Embeddable chat widget with scoped embed tokens

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-embeddable-backend

**Summary:** Widget under src/frontend/ + src/routes/embed/ with scoped token and origin allowlist.
**Context:** XG-17 (2026-12-13 duplicate check); epic-embeddable-backend (git issue 236d7c6).
**Acceptance Criteria:** Widget bundle, embed route, scoped token, origin allowlist, backend half not re-specified.

## Summary

Add a widget bundle under `src/frontend/` plus `src/routes/embed/`, a scoped token, and an origin allowlist. Do not re-specify the backend half. Cross-link the scoped-token ticket. This is XG-17 from the 2026-12-13 duplicate check.

## Context

Under epic-embeddable-backend (git issue 236d7c6). Backend half already has an owner; this ticket covers the frontend widget and embed route only.

## Acceptance Criteria

- [ ] Widget bundle added under `src/frontend/`.
- [ ] Embed route added under `src/routes/embed/`.
- [ ] Scoped embed token required; origin allowlist enforced.
- [ ] Backend half not re-specified.
- [ ] Scoped-token ticket cross-linked.

## Open Questions

**Caveats:** none — no decision gate recorded (XG-17 gate = none). Hazards: token scope is an authorization boundary (default deny on unknown origin); no new lock lifecycle; idempotent embed route; observable via origin-allowlist tests.

