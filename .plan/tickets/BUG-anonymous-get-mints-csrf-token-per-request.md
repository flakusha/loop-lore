<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: non-public anonymous GETs mint CSRF tokens per request (AB-3 residual)

**Status:** Done
**Resolution:** Already fixed on dev (dca3f2f53, 9b2bff982): decideCsrf issues no token when there is no session or stable solo userId binding, so anonymous GETs mint nothing while session/public consumers keep their token flow. Regression tests in src/middleware/csrf.test.ts and csrf.integration.test.ts. Verified 2026-12-17 in tree/next-wave-1217.
**Priority:** medium
**Effort:** Small
**Caveats:** security

**Summary:**

Residual of AB-3: non-public anonymous GET requests still mint a fresh CSRF token per request, which is wasted work on responses that never need a token and churns token state for no consumer. Stop minting tokens where no legitimate CSRF consumer exists, while keeping the token flow intact for the public/form paths that actually use it.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S3, AB-3 residual): non-public anonymous GETs still mint CSRF tokens per request. Sources: .tmp/research/remaining-followups-2026-12-13.md S5#3 residual D7, .tmp/intercom/FOLLOWUPS-research-1216.md S3, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [ ] Non-public anonymous GETs no longer mint a CSRF token per request
- [ ] Paths that legitimately consume a CSRF token still receive one and the existing CSRF protections pass unchanged
- [ ] Regression tests cover a non-public anonymous GET (no token minted) and a legitimate token consumer (token issued and accepted)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 0a53e03
