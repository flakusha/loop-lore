<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Autorouting per-chat generation pin, settings picker, and harness generationProvider debit

**Status:** In Progress
**Status Note:** Implemented on branch `autorouting-slices-1-6` only, NOT on dev: `90ffc072d` (chat pin write path), `1e045e516` (harness `generationProvider` debit + chat pin picker), `5edbe71b8` (pin blob consistency, usage debit guard, TUI ack). Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker.
**Priority:** High
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** authorization, stale state, pin consistency between gm_config blob and chatPin field

**Summary:**

A chat can pin a generation provider/model (`gm_config.provider`/`model`, written via the `chatPin` PUT field and the chat-settings picker `_chatPinProvider`/`_chatPinModel`); blank returns to Auto routing. The write path validates and persists the pin server-side (`src/chat/service/crud/update.ts`, `src/validation/schemas/chat.ts`); strict-select enforcement happens at prepare-generation/registry time. Harness profiles may name a `generationProvider` instance whose turns debit the shared token ledger (join key only; absent = no debit).

**Context:**

Implemented on branch autorouting-slices-1-6 only, NOT on dev: 90ffc072d (chat pin write path), 1e045e516 (harness generationProvider debit + chat pin picker), 5edbe71b8 (pin blob consistency, usage debit guard, TUI ack) - see Status Note above. Pending landing with the umbrella TASK-autorouting-slices-1-11-landing-tracker; builds on TASK-autorouting-tos-pool-and-nonprogramming-ack (Dependencies below).

**Acceptance Criteria:**

- [x] Pin write path (service + validation schemas) and prune-on-clear semantics (`90ffc072d`)
- [x] Settings UI picker in chat-settings modal + gm-config presentation helpers (`1e045e516`)
- [x] Harness `generationProvider` config field, validator, JSON/env schema regen, ledger debit (`1e045e516`)
- [x] Residual fixes: pin blob consistency, usage debit guard, TUI ack (`5edbe71b8`)
- [x] Tests: `gm-config.test.ts` chat-pin suite, `chat-settings.test.ts` pin cases, `crud/update.test.ts`
- [ ] Landed on dev (flip to Done with landing SHA)

**Dependencies:** umbrella TASK-autorouting-slices-1-11-landing-tracker; builds on TASK-autorouting-tos-pool-and-nonprogramming-ack (pinned restricted providers hard-error at generation time). Follow-up stacked separately: pick-time ToS warning + click-through in the picker.

git issue: 72d7702


## Residuals/Follow-ups

Tracked in branch autorouting-gaps-234:

- Pick-time ToS click-through — shipped client-side in `e93111129` with the flavor-matrix compromise.
- Non-admin provider-restriction endpoint + picker server-truth wiring — done in the residuals lane: authenticated `GET /providers/:name/restriction` returns only `{name, restriction}` from the server `instanceRestriction` resolution; the picker fetches it debounced (cached per name in-session) and falls back to the client flavor matrix on failure. Profile-named restricted pins (e.g. `codex-sub`) now warn.
- Admin `authMode` form control — done in the residuals lane.
- Sibling slices for items 6/7/8 land separately in the same branch.
- **Operator decisions pending:** C2 (BYO subscription credentials) is blocked-by-construction — the BYO pool requires an API key and `ProviderInstanceConfig` has no subscription-sign-in field; decision needed: whether/when to add a subscription credential type to instance config (new field + auth path) or keep API-key-only permanently. T3 (SIWC partner) remains unresolved; decision needed: whether to pursue an SIWC partner integration at all, and if so which partner/protocol and entitlement proof. No code for either in the D4/D5 lane.

## Operator decisions 2026-12-20

Appended on branch `autorouting-next` (stacked on `autorouting-gaps-234` @ `c06056afb`); status unchanged — implemented on the branch stack only, NOT on dev. Detail: `.tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md`.

- **Landing:** handed to the finalization agent (`.tmp/intercom/FINALIZATION-autorouting-stack-2026-12-20.md`); not finalized here.
- **C2 approved direction (OPTION B):** BYO subscription env credential keys + shared-state isolation; ⓘ notice bubble REQUIRED on this picker for ToS-limited providers → TASK-byo-subscription-env-credentials.
- **T3 replaced (option b):** SIWC partner pursuit skipped; provider usage/quota/pricing APIs + ACP harness collection → TASK-provider-usage-quota-discovery.
- **Pricing OPTION C:** $/1M derivation where available + admin fill; missing info is not a blocker → TASK-per-model-pricing-per-1m-tokens.
- **Prognosis:** (a) chars/4 now (assembled-prompt estimate in `c06056afb`); (b) tokenizer-based counting planned → TASK-tokenizer-based-prognosis-estimate.

