<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: /api/admin/build-id allowlist entry lacks exact:true

**Status:** Done
**Resolution:** The /api/admin/build-id allow entry already carries exact:true (10d0f460c); added the documenting guard comment on 2026-12-17 in tree/next-wave-1217. Regression tests in src/middleware/require-auth-guard.test.ts cover the exact path and reject subpaths.
**Priority:** medium
**Effort:** Small
**Caveats:** security, authorization

**Summary:**

The central guard allowlist entry for /api/admin/build-id lacks exact:true, so prefix matching may allowlist subpaths under that route that were never meant to be anonymous. The entry must match exactly, and the guard comment must say so.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S3, RF-B.11): /api/admin/build-id allowlist lacks exact:true plus guard comment. Sources: .tmp/research/remaining-followups-2026-12-13.md S4#11, .tmp/intercom/FOLLOWUPS-research-1216.md S3, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [ ] /api/admin/build-id allowlist entry sets exact:true; subpaths are not allowlisted by prefix
- [ ] Guard comment documents the exact-match requirement for this entry
- [ ] Regression tests: exact path allowed as before, nested path not allowlisted
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: a7d08e0
