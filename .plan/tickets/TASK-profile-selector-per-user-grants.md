<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: profile selector per-user grants

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** security, authorization

**Summary:**

Gate harness profile selection on per-user grants: a user may only select profiles granted to them, and administrators manage those grants. The grants policy is settled (PLAN-index-1214g S4.21); this ticket is the build leg.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-intercom-1216.md, .tmp/intercom/FOLLOWUPS-hier-1216.md S2): profile selector per-user grants, S4.21 settled. Related existing selector work (ToS dispatch guard, quota double-fetch BUG) governs dispatch-time checks, not who may select a profile. Sources: .tmp/intercom/PLAN-index-1214g.md S4.21, .tmp/intercom/FOLLOWUPS-intercom-1216.md, .tmp/intercom/FOLLOWUPS-hier-1216.md S2.

**Acceptance Criteria:**

- [ ] Per-user profile grants are stored and consulted by the profile selector; ungranted profiles are not offered/selectable
- [ ] Administrators can view and change a user grants through an admin surface
- [ ] Enforcement is server-side (a direct dispatch with an ungranted profile is rejected, not merely hidden in UI)
- [ ] Regression tests cover granted, ungranted, and admin-grant-change paths
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: b28dfc3
