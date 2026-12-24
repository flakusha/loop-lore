<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Autorouting shared token ledger, aux pool adoption, and urgency weighting

**Status:** In Progress
**Status Note:** Implemented on branch `autorouting-slices-1-6` only, NOT on dev: `f6e6f3f31` (aux pool adoption and shared token ledger), urgency weighting in `565bf5c3c` (`router-urgency.test.ts`, `router.ts`). Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker.
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** idempotency of ledger debits, TOCTOU on budget reads, fail-open vs fail-closed on missing ledger rows

**Summary:**

Generation and harness turns debit one shared token ledger (`src/generation/routing/token-ledger.ts`) keyed by provider instance (`generationProvider` join key); the aux pipeline adopts the same candidate pool (`buildCandidatePool` with the non-programming ToS filter, since aux tasks are non-programming surfaces) instead of its own provider picking, and the router applies urgency weighting so urgent turns win budget contention.

**Context:**

Implemented on branch autorouting-slices-1-6 only, NOT on dev: f6e6f3f31 (aux pool adoption and shared token ledger), urgency weighting in 565bf5c3c (router-urgency.test.ts, router.ts) - see Status Note above. Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker; ledger debit joins on the generationProvider field from TASK-autorouting-per-chat-pin-and-picker (Dependencies below).

**Acceptance Criteria:**

- [x] Shared token ledger (`token-ledger.ts`) with debit/credit accounting, failover-aware
- [x] Aux pipeline consumes the shared candidate pool (`f6e6f3f31`, `src/aux-pipeline/runner.ts`)
- [x] Urgency weighting in router ranking (`565bf5c3c`)
- [x] Tests: `token-ledger.test.ts`, `aux-pipeline.test.ts`, `router-urgency.test.ts`
- [ ] Landed on dev (flip to Done with landing SHA)

**Dependencies:** umbrella TASK-autorouting-slices-1-11-landing-tracker; ledger debit joins on the `generationProvider` field from TASK-autorouting-per-chat-pin-and-picker.


git issue: affdd3a

## Residuals/Follow-ups

Tracked in branch autorouting-gaps-234:

- Sibling slices for items 6/7/8 (aux/ledger-adjacent) land separately in the same branch; this ticket's acceptance above is unaffected.
- Non-admin provider-restriction endpoint + admin `authMode` form control — done in the residuals lane (pool resolution now reachable from picker and admin form).
- Pre-existing `pool.ts` lint errors (2x jsdoc @throws, 1x bare JSON.parse) — still open; fix before the landing lint gate.
- **Operator decisions pending:** C2 (BYO subscription credentials) is blocked-by-construction — the BYO pool requires an API key and `ProviderInstanceConfig` has no subscription-sign-in field; decision needed: whether/when to add a subscription credential type to instance config (new field + auth path) or keep API-key-only permanently. T3 (SIWC partner) remains unresolved; decision needed: whether to pursue an SIWC partner integration at all, and if so which partner/protocol and entitlement proof. No code for either in the D4/D5 lane.

## Operator decisions 2026-12-20

Appended on branch `autorouting-next` (stacked on `autorouting-gaps-234` @ `c06056afb`); status unchanged — implemented on the branch stack only, NOT on dev. Detail: `.tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md`.

- **Landing:** handed to the finalization agent (`.tmp/intercom/FINALIZATION-autorouting-stack-2026-12-20.md`); not finalized here.
- **C2 approved direction (OPTION B):** BYO subscription env credential keys + shared-state isolation (per-user pool only) + required ⓘ notice bubble → TASK-byo-subscription-env-credentials.
- **T3 replaced (option b):** SIWC partner pursuit skipped; provider usage/quota/pricing APIs + ACP harness collection into this ledger → TASK-provider-usage-quota-discovery.
- **Pricing OPTION C:** $/1M derivation where available + admin fill; missing info is not a blocker → TASK-per-model-pricing-per-1m-tokens.
- **Prognosis:** (a) chars/4 now (assembled-prompt estimate in `c06056afb`); (b) tokenizer-based counting planned → TASK-tokenizer-based-prognosis-estimate.

