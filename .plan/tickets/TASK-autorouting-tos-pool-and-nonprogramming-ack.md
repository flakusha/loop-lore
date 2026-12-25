<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Autorouting ToS candidate pool, strict-select precedence, and non-programming ack

**Status:** In Progress
**Status Note:** Implemented on branch `autorouting-slices-1-6` only, NOT on dev: `924de0b2b` (gate non-programming surfaces by ToS restriction), `565bf5c3c` (strict-select pin threading and ToS pool builder). Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker.
**Priority:** High
**Effort:** Medium
**Epic:** epic-external-harness-acp
**Caveats:** security, authorization, fail-closed defaults, stale state

**Summary:**

Non-programming surfaces (chat/RPG/general/aux) must exclude `coding-plan-restricted` providers unless an admin non-programming acknowledgement is in force. On the branch: `src/generation/routing/pool.ts` builds the candidate pool with the ToS surface filter applied before ranking (`instanceRestriction` proves api-key/byok/local entitlements; unknown subscription-capable flavors fail closed), the registry threads strict-select pin precedence, and the non-programming ack lives in the harness admin-settings store with admission predicates (`nonprogrammingTosDenied`/`nonprogrammingTosDenialCode`, denial code `tos_nonprogramming_unacknowledged:<name>`) plus the admin UI toggle.

**Context:**

Implemented on branch autorouting-slices-1-6 only, NOT on dev: 924de0b2b (gate non-programming surfaces by ToS restriction), 565bf5c3c (strict-select pin threading and ToS pool builder) - see Status Note above. Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker (Dependencies below); follow-up harness profile authMode proof is recorded in Residuals/Follow-ups below.

**Acceptance Criteria:**

- [x] Candidate pool + ToS surface filter in `pool.ts` (`buildCandidatePool`, `isExcludedFromNonProgramming`, named pool-denial errors)
- [x] Strict-select pin precedence threaded through registry/prepare-generation (`565bf5c3c`)
- [x] Non-programming ack store + admission predicates + admin UI (`924de0b2b`)
- [x] Tests: `pool.test.ts`, `registry-strict-pin.test.ts`, `profile-admission.test.ts`, `provider-tos.test.ts`, `admin-settings.test.ts`
- [ ] Landed on dev (flip to Done with landing SHA)

**Dependencies:** umbrella TASK-autorouting-slices-1-11-landing-tracker. Follow-up stacked separately: harness profile `authMode` proof so `providerTosRestriction(flavor, authMode)`'s unrestricted branch is reachable for harness profiles.


git issue: f15f7a2

## Residuals/Follow-ups

Tracked in branch autorouting-gaps-234:

- Admin `authMode` form control — done in the residuals lane (select on the profile add/edit form, CRUD schema/record/save path, override-wins settings view).
- Non-admin provider-restriction endpoint exposing `instanceRestriction` — done in the residuals lane.
- Pre-existing `pool.ts` lint errors (2x jsdoc @throws, 1x bare JSON.parse) — still open; fix before the landing lint gate.
- Sibling slices for items 6/7/8 land separately in the same branch.
- **Operator decisions pending:** C2 (BYO subscription credentials) is blocked-by-construction — the BYO pool requires an API key and `ProviderInstanceConfig` has no subscription-sign-in field; decision needed: whether/when to add a subscription credential type to instance config (new field + auth path) or keep API-key-only permanently. T3 (SIWC partner) remains unresolved; decision needed: whether to pursue an SIWC partner integration at all, and if so which partner/protocol and entitlement proof. No code for either in the D4/D5 lane.

## Operator decisions 2026-12-20

Appended on branch `autorouting-next` (stacked on `autorouting-gaps-234` @ `c06056afb`); status unchanged — implemented on the branch stack only, NOT on dev. Detail: `.tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md`.

- **Landing:** handed to the finalization agent (`.tmp/intercom/FINALIZATION-autorouting-stack-2026-12-20.md`); not finalized here.
- **C2 approved direction (OPTION B):** BYO subscription env credential keys + shared-state isolation + required ⓘ notice bubble for ToS-limited providers → TASK-byo-subscription-env-credentials.
- **T3 replaced (option b):** SIWC partner pursuit skipped; provider usage/quota/pricing APIs + ACP harness collection → TASK-provider-usage-quota-discovery.
- **Pricing OPTION C:** $/1M derivation where available + admin fill; missing info is not a blocker → TASK-per-model-pricing-per-1m-tokens.
- **Prognosis:** (a) chars/4 now (assembled-prompt estimate in `c06056afb`); (b) tokenizer-based counting planned → TASK-tokenizer-based-prognosis-estimate.

