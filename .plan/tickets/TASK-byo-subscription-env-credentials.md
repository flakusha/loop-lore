<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: BYO subscription env credentials

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-external-harness-acp
**Caveats:** security, authorization, stale state, credential leakage into shared assistant/harness/chat state

**Summary:**

Operator decision 2026-12-20 (C2, OPTION B variant): ToS may block custom client/harness; for related providers with this limitation the ⓘ notice bubble is REQUIRED; env file should support these credential keys; they must NOT leak into shared assistant/harness/chat state.

**Context:**

Today `ProviderInstanceConfig` (`packages/core/src/config/schema/providers.ts`) has no subscription-sign-in field — the BYO pool requires an API key (blocked-by-construction), and harness profile credentials ride `command` argv, never read by loop-lore.

## Scope

- Env file supports subscription credential keys (`.credentials.env` / generated env schema in `packages/core/src/config/`); add credential type + auth path so subscription auth is expressible per instance/profile.
- Isolation: subscription credentials stay in the per-user BYO pool — never debit or surface in shared assistant/harness/chat state. Route through existing proof points: `poolScopeFor` (`src/generation/routing/token-ledger.ts`), `instanceRestriction` (`src/generation/routing/pool.ts`).
- ⓘ notice bubble REQUIRED on pick surfaces for ToS-limited providers: chat pin picker (`src/frontend/alpine/chat-settings.ts`, `gm-config-presentation.ts`) and actor pin form (`src/frontend/pages/actor-pin.ts`), presenting the server restriction verdict (`GET /api/v1/providers/:name/restriction`). Backend gate unchanged.

**Acceptance Criteria:**

- [ ] Subscription credential keys load from env file and resolve per instance/profile without entering shared state
- [ ] BYO subscription turns debit only the per-user pool (test like existing token-ledger BYO test)
- [ ] ⓘ notice bubble shown on chat + actor pickers for coding-plan-restricted verdicts
- [ ] Tests for credential resolution, isolation, and bubble visibility

**Dependencies:** TASK-autorouting-tos-pool-and-nonprogramming-ack; .tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md §2

