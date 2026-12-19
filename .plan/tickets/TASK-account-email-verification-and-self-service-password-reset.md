<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Account email verification and self-service password reset

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-auth-access

**Summary:** Capture a per-account email, verify it, and offer self-service password reset instead of admin-only reset.

**Context:** `Users` has no email/verified column (`src/db/schema-core.ts:203-217`); registration accepted username+password only (`src/routes/auth/register.ts:96-118`) and the public route set had no verify/forgot route (`src/routes/auth/index.ts:102-176`). Implementation landed in the `promotion-1204` worktree: migration `023_account_email_verification.ts`, hashed single-use `account_tokens`, four public JSON endpoints, no account enumeration, and reuse of the existing real SMTP bridge (`MessageBridge.send`) rather than a new dependency or fake sender. Transport owner: `TASK-EMAIL-INTEGRATION`; also linked to `epic-email-integration`.

**Acceptance Criteria:**

- [ ] Email is captured and stored per operator choice (optional at registration, backward-compatible with username+password clients).
- [ ] Verification and forgot-password endpoints are served behind the chosen channel; a missing bridge returns 503 rather than a silent no-op.
- [ ] No account enumeration on unauthenticated flows — identical responses for known/unknown addresses and for invalid/expired/replayed tokens.

**Caveats:** Authorization (reset revokes every existing session); security (SHA-256 digest only, 30-min TTL, atomic single-use consumption); partial failure (delivery failure fails closed); stale state (no uniqueness index yet — duplicate addresses pick one row by order); idempotency (token replay refused).
