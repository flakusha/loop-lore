<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: HEAD unconditionally allowlisted in central auth guard

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Caveats:** security, authorization

**Summary:**

The central auth guard allowlists HEAD unconditionally instead of matching it as GET, so an anonymous HEAD request reaches routes that were never allowlisted for anonymous access. HEAD must follow the GET allowlist decision for the same path, not bypass it.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S3, AB-5): HEAD unconditionally allowlisted in central guard, match as GET; cited source require-auth-guard.ts:293 (Dec-13, re-verify at start). Sources: .tmp/research/remaining-followups-2026-12-13.md S5#5, .tmp/intercom/FOLLOWUPS-research-1216.md S3, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [ ] HEAD is matched as GET against the guard allowlist; no unconditional HEAD allowlist entry remains
- [ ] Anonymous HEAD to a non-allowlisted route is rejected exactly like anonymous GET; regression tests cover allowlisted and non-allowlisted paths
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: a5f11ff
