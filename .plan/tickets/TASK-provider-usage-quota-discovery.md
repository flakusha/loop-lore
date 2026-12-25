<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Provider usage quota discovery

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** TOCTOU, stale state, partial failure, idempotency, observability

**Summary:**

Operator decision 2026-12-20 (T3 reframed, option b): skip SIWC partner pursuit; providers have usage/quota/pricing APIs (documented); ACP can call another harness from lolo and collect usage/pricing/limits/remaining quota — plan discovery via those channels. This REPLACES the previous T3 SIWC-partner item recorded in the 5 TASK-autorouting-* tickets.

**Context:**

Operator decision 2026-12-20 (T3 reframed, option b) - see Summary above. This replaces the previous T3 SIWC-partner item recorded in the 5 TASK-autorouting-* tickets (Dependencies below; decision record DECISIONS-autorouting-next-2026-12-20.md section 3). Today the shared ledger is fed only by the 429-fold in call-with-failover.ts (Scope below).

## Scope

- Provider channels: documented usage/quota/pricing APIs per provider; fold results into the existing quota channel `sharedTokenLedger.applyUsageReports({scope, provider, model, reports})` + `isExhausted` (`src/generation/routing/token-ledger.ts`), currently fed only by the 429-fold in `call-with-failover.ts`.
- ACP channel: lolo calls another harness via ACP and collects usage/pricing/limits/remaining quota from turn results. Seams: `ProfileSelector` success path (`src/integrations/harness/profile-selector.ts`, records totalTokens today), harness usage ledger, `AcpProfileConfig.generationProvider` join key (`packages/core/src/config/schema/harness.ts`).
- Discovery output feeds per-model $/1M pricing (TASK-per-model-pricing-per-1m-tokens) and prognosis headroom (`TokenLedger.remainingTokens()`).

**Acceptance Criteria:**

- [ ] Discovery readers for provider usage/quota/pricing APIs write `{status, resetsAt}`-shaped reports into the shared ledger
- [ ] ACP-collected usage/pricing/remaining quota from a called harness lands in the same ledger keyed by generationProvider instance
- [ ] Failures/timeouts in discovery never break dispatch (ledger unchanged on error)
- [ ] Tests: report folding, ACP collection seam, error paths

**Dependencies:** replaces T3 in TASK-autorouting-tos-pool-and-nonprogramming-ack residuals; .tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md §3

