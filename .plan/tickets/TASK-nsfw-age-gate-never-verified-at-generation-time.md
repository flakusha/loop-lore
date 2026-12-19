<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: NSFW age gate never verified at generation time

**Summary:** Generation-time NSFW consent/age gate verified at two canonical call sites.
**Context:** XG-18 stale-premise close/flip, 2026-12-13 duplicate check.
**Acceptance Criteria:** Both generation and send paths call checkNsfwWithConsent before rating enforcement.


**Status:** Done
**Status Note:** Closed as shipped 2026-12-13. Verified `src/generation/auto-gen/content-hooks.ts:105` and `src/routes/messages/guards.ts:234` both call `checkNsfwWithConsent`; the "never verified at generation time" premise is stale. No new ticket.
**Priority:** high
**Effort:** Medium

## Summary

2026-12-13 correction (stale premise): the age-gate consent verdict is now enforced at generation time. `src/generation/auto-gen/content-hooks.ts:105` calls `checkNsfwWithConsent({ database, config, userId, chatId, actorId })` inside `checkNsfwEligibility` for NSFW-rated actors before rating enforcement, and `src/routes/messages/guards.ts:234` calls the same canonical verdict on the send/invite path. Generation is no more permissive than the explicit API surfaces; self-settable `max_rating` is no longer the sole enforcement point. Closed as shipped.

## Acceptance Criteria

- [x] Generation-time NSFW consent/age gate enforced at `src/generation/auto-gen/content-hooks.ts:105` via `checkNsfwWithConsent`.
- [x] Send-time enforcement at `src/routes/messages/guards.ts:234` via the same canonical verdict.
- [x] Documentation updated (stale premise corrected in this ticket).
