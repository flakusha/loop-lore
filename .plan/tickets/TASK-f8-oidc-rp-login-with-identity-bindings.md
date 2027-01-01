<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: F8 OIDC RP login with identity bindings

**Summary:** OIDC RP assertion to verified binding, opt-in JIT/SCIM provisioning, claim→role mapping.
**Context:** XG-09 stale-premise amendment, 2026-12-13 duplicate check; epic-auth-channel-provisioning.
**Acceptance Criteria:** JIT/SCIM + claim→role + config/schema; IdP choice remains an operator decision.


**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-auth-channel-provisioning

## Summary

Optional OIDC relying-party assertion to verified binding table, with opt-in JIT/SCIM provisioning and claim→role mapping in `src/users/roles.ts` plus config/schema entries, and revocation handling. Part of epic Authentication Channel Provisioning. The old "no auto-provisioning" premise is dropped (XG-09, 2026-12-13).

## Acceptance Criteria

- [ ] OIDC RP assertion maps to a verified binding.
- [ ] Opt-in JIT/SCIM provisioning with config flag (default off).
- [ ] Claim→role mapping added in `src/users/roles.ts`.
- [ ] Config/schema entries for IdP metadata and claim mapping.
- [ ] Revocation handling.

## Open Questions

**Caveats:** IdP choice (OIDC vs SAML) stays an operator decision; not resolved by this amendment.
