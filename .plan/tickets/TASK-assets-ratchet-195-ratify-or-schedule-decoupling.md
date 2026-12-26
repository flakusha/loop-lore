<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Assets ratchet 195: ratify or schedule decoupling

**Status:** Blocked
**Epic:** epic-monorepo-package-separation.md
**Priority:** medium
**Effort:** Medium
**Caveats:** open operator decision — the vocabulary has no "held/needs decision" status, so Blocked is used pending the call. Recommendation on file: ratify.

**Summary:**

**Context:**

Operator decision on the assets boundary ratchet, currently pinned at 195 `src/`-reaching import lines (`packages/assets/src/assets-boundary-relative.test.ts:33`, re-pinned 174→192→195; ~54 offender files, 18 distinct app targets):

- **Ratify** (recommended, docket D5 recommendation A in `.tmp/intercom/DECISIONS-docket-2026-12-22.md:40-44`): the 195 pin is a measured fact; keep it, file decoupling as its own ticket, ratchet down opportunistically.
- **Decouple**: schedule the programme (controller.ts:29-46, serve-handlers.ts:14-17, matting-routes.ts:22-41 per PSH:38) — real multi-file work with no functional gain. Size if chosen: L.

**Acceptance Criteria:**

- [ ] Operator decision recorded on this ticket
- [ ] If ratified: ratchet stays 195 and a decoupling ticket exists
- [ ] If decoupled: decoupling programme ticket filed with size estimate
