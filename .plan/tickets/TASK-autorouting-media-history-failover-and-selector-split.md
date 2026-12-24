<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Autorouting media-history ordering, per-model failover candidates, and profile-selector split

**Status:** In Progress
**Status Note:** Implemented on branch `autorouting-slices-1-6` only, NOT on dev: `4354ac557` (media history, story ToS assert, cache hints), `60e8ba240` (per-model failover candidates), `05f145fae` (split profile-selector types and facts). Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker.
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** ordering stability, cache-affinity staleness, file-size gate on the selector modules

**Summary:**

Media generation consults recent media history for ordering/cache hints (`src/generation/routing/media-history.ts`), story-mode asserts ToS admissibility for pinned providers before generation, and the registry gains per-model failover candidates so a failing model falls over within the same provider before crossing providers. The harness profile selector is split into `profile-selector-types.ts` and `profile-selector-facts.ts` (selector orchestration stays in `profile-selector.ts`) to stay under the file-size gate.

**Context:**

Implemented on branch autorouting-slices-1-6 only, NOT on dev: 4354ac557 (media history, story ToS assert, cache hints), 60e8ba240 (per-model failover candidates), 05f145fae (split profile-selector types and facts) - see Status Note above. Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker (Dependencies below); residuals and operator decisions are recorded in the sections below.

**Acceptance Criteria:**

- [x] Media-history ordering + cache hints (`4354ac557`)
- [x] Story-mode ToS assert for pinned providers (`4354ac557`, building on `90ffc072d` cascade pins)
- [x] Per-model failover candidates in registry/`call-with-failover` (`60e8ba240`)
- [x] Profile-selector split into types/facts modules (`05f145fae`)
- [x] Tests: `media-history.test.ts`, `registry-per-model.test.ts`, `story-mode.test.ts` ToS cases
- [ ] Landed on dev (flip to Done with landing SHA)

**Dependencies:** umbrella TASK-autorouting-slices-1-11-landing-tracker.

git issue: a846594


## Residuals/Follow-ups

Tracked in branch autorouting-gaps-234:

- Slice 11 test overclaim fixed in the residuals lane: renamed to "image failover orders by performed history (healthy first, unhealthy still attempted)" to match the reorder-only semantics (no behavior change).
- Sibling slices for items 6/7/8 land separately in the same branch.
- Non-admin provider-restriction endpoint + admin `authMode` form control — done in the residuals lane.
- Pre-existing `pool.ts` lint errors — still open; fix before the landing lint gate.
- **Operator decisions pending:** C2 (BYO subscription credentials) is blocked-by-construction — the BYO pool requires an API key and `ProviderInstanceConfig` has no subscription-sign-in field; decision needed: whether/when to add a subscription credential type to instance config (new field + auth path) or keep API-key-only permanently. T3 (SIWC partner) remains unresolved; decision needed: whether to pursue an SIWC partner integration at all, and if so which partner/protocol and entitlement proof. No code for either in the D4/D5 lane.

## Operator decisions 2026-12-20

Appended on branch `autorouting-next` (stacked on `autorouting-gaps-234` @ `c06056afb`); status unchanged — implemented on the branch stack only, NOT on dev. Detail: `.tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md`.

- **Landing:** handed to the finalization agent (`.tmp/intercom/FINALIZATION-autorouting-stack-2026-12-20.md`); not finalized here.
- **C2 approved direction (OPTION B):** BYO subscription env credential keys + shared-state isolation + required ⓘ notice bubble → TASK-byo-subscription-env-credentials.
- **T3 replaced (option b):** SIWC partner pursuit skipped; provider usage/quota/pricing APIs + ACP harness collection → TASK-provider-usage-quota-discovery.
- **Pricing OPTION C:** per-model $/1M derivation where available + admin fill (per-model candidates currently cost-unknown); missing info is not a blocker → TASK-per-model-pricing-per-1m-tokens.
- **Prognosis:** (a) chars/4 now (assembled-prompt estimate in `c06056afb`); (b) tokenizer-based counting planned → TASK-tokenizer-based-prognosis-estimate.

