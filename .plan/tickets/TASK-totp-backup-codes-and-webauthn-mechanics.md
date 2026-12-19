<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: TOTP backup codes and WebAuthn mechanics

**Summary:** (none captured)
**Context:** (none captured)
**Summary:** Implement TOTP enrollment/verification, single-use hashed backup codes (10 codes per enrollment, sha-256 + pepper), and WebAuthn registration/assertion behind a shared challenge service. Part of `epic-auth-channel-provisioning.md` F2; mirrors the existing `epic-two-factor-auth.md` tasks.
**Context:** Per `.plan/backlog-archive.md § priority-p3-p5` § P4, MFA (TOTP) deferred to P6+ (2026-08-05 local-only auth) and re-planned 2026-09-02 (epic-auth-channel-provisioning.md + matrix-authentication-channels.md). WebAuthn is the modern replacement; backup codes are the recovery path for both TOTP and WebAuthn loss. All three share the challenge/response service so the rotation + cooldown logic lives in one place.
**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-auth-channel-provisioning

## Summary

TOTP enrollment/verify, single-use hashed backup codes, WebAuthn registration/assertion behind shared challenge service. Part of epic Authentication Channel Provisioning (F2); mirrors epic-two-factor-auth tasks.

**Acceptance Criteria:**

- [x] TOTP enrollment/verification shipped (RFC 6238 SHA-1/30s/6-digit, otpauth URI, ±1 step window, replay refusal via `totp_last_step`, confirmation-gated activation, code-gated disable) — Tier 1 item 1.8, operator BUILD ruling
- [x] Single-use hashed backup codes (10 per enrollment, SHA-256 digests, minted at confirmation, spent through the TOTP verify endpoint)
- [ ] WebAuthn registration/assertion — not built; remains the open remainder of this ticket
- [x] Tests passing (targeted: primitive/RFC vectors, enrollment lifecycle, mounted routes, migration 037 + golden schema)
- [x] Documentation updated (`docs/guide/mfa.md` TOTP + recovery sections)

**Progress note (2026-12-10):** TOTP + recovery codes landed in worktree `tree/t1-mfa-totp-1210` (migration `037_mfa_totp_factor`, sealed per-user-KEK secret storage, step-CAS replay refusal). WebAuthn stays open; ticket remains In Progress until it ships or is split out.
