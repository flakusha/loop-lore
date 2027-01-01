<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Autorouting Slices 1-11 landing tracker

**Status:** In Progress
**Status Note:** Implemented on branch `autorouting-slices-1-6` (tip `05f145fae`), NOT landed on dev. Slices 5-11 shipped as commits `924de0b2b`, `565bf5c3c`, `f6e6f3f31`, `90ffc072d`, `4354ac557`, `1e045e516`, `60e8ba240`, `5edbe71b8`, `05f145fae`. Dev lacks this code; tickets below track the branch work until landing. The `autorouting-gaps-234` worktree stacked on `05f145fae` adds the picker ToS click-through and harness `authMode` proof on top.
**Priority:** High
**Effort:** Large
**Epic:** epic-model-rankings-history
**Caveats:** TOCTOU, security, authorization, stale state, idempotency, observability

**Summary:**

Umbrella tracker for the untracked autorouting branch work (Slices 5-11 plus residuals, picker, and the profile-selector split) that exists only on `autorouting-slices-1-6`. The branch-level plan (Slices 1-4) landed earlier; the slices below were implemented on the branch without `.plan` tickets. This ticket is the landing checklist; the four grouped tickets carry the per-slice acceptance criteria.

**Context:**

Implemented on branch autorouting-slices-1-6 (tip 05f145fae), NOT landed on dev - see Status Note above. Slices 5-11 shipped as commits on that branch (924de0b2b, 565bf5c3c, f6e6f3f31, 90ffc072d, 4354ac557, 1e045e516, 60e8ba240, 5edbe71b8, 05f145fae); dev lacks this code and the four grouped tickets below carry the per-slice acceptance criteria. The autorouting-gaps-234 worktree stacked on 05f145fae adds the picker ToS click-through and harness authMode proof.

## Grouped tickets

- TASK-autorouting-tos-pool-and-nonprogramming-ack — candidate pool + ToS surface filter (`pool.ts`), strict-select precedence, non-programming ack store/admission/admin UI. Epic: epic-external-harness-acp.
- TASK-autorouting-per-chat-pin-and-picker — per-chat generation pin write path + settings UI, harness `generationProvider` shared-ledger debit. Epic: epic-model-rankings-history.
- TASK-autorouting-shared-ledger-aux-urgency — shared token ledger, aux pool adoption, urgency weighting. Epic: epic-model-rankings-history.
- TASK-autorouting-media-history-failover-and-selector-split — media-history ordering, per-model failover candidates, profile-selector split, story ToS assert + cache hints. Epic: epic-model-rankings-history.

**Acceptance Criteria:**

- [x] Branch implementation complete for Slices 5-11 on `autorouting-slices-1-6` (tip `05f145fae`)

git issue: 828a105

- [x] Grouped tickets filed for the branch work (this batch)
- [ ] Branch rebased onto dev and landed (finalize); ticket statuses flipped to Done with landing SHAs at merge time
- [ ] Post-merge `.plan/tickets/index.json` regeneration (deferred per linked-worktree convention; not regenerated in the worktree)

**Dependencies:** none for filing; landing depends on the grouped tickets and on the stacked `autorouting-gaps-234` follow-ups (picker ToS click-through, harness `authMode`).

## Residuals/Follow-ups

Tracked in branch autorouting-gaps-234:

- Non-admin provider-restriction endpoint + chat-settings picker server-truth wiring — done in the residuals lane (profile-named restricted pins such as `codex-sub` now warn at pick time).
- Admin `authMode` form control on the harness profile add/edit form — done in the residuals lane (form, schema, CRUD save path).
- Sibling slices for items 6/7/8 land separately in the same branch.
- Slice 11 test renamed to its reorder-only semantics (media-history ordering) — done in the residuals lane.
- Pre-existing `pool.ts` lint errors (2x jsdoc @throws, 1x bare JSON.parse) — still open; fix before the landing lint gate.
- `.plan/tickets/index.json` regeneration deferred to post-merge (linked-worktree convention).
- **Operator decisions pending:** C2 (BYO subscription credentials) is blocked-by-construction — the BYO pool requires an API key and `ProviderInstanceConfig` has no subscription-sign-in field; decision needed: whether/when to add a subscription credential type to instance config (new field + auth path) or keep API-key-only permanently. T3 (SIWC partner) remains unresolved; decision needed: whether to pursue an SIWC partner integration at all, and if so which partner/protocol and entitlement proof. No code for either in the D4/D5 lane.

## Operator decisions 2026-12-20

Appended on branch `autorouting-next` (stacked on `autorouting-gaps-234` @ `c06056afb`); status unchanged — stack implemented on branches only, NOT on dev, landing AC still unchecked. Detail: `.tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md`; landing steps: `.tmp/intercom/FINALIZATION-autorouting-stack-2026-12-20.md`.

- **Landing:** handed to the finalization agent; this stack is NOT finalized/reindexed here (`.plan` index regen post-merge on dev).
- **C2 approved direction (OPTION B):** BYO subscription env credential keys + shared-state isolation + required ⓘ notice bubble → TASK-byo-subscription-env-credentials.
- **T3 replaced (option b):** SIWC skipped; provider usage/quota/pricing APIs + ACP collection → TASK-provider-usage-quota-discovery.
- **Pricing OPTION C:** $/1M derivation + admin fill; missing info not a blocker → TASK-per-model-pricing-per-1m-tokens.
- **Prognosis:** (a) chars/4 now; (b) tokenizer counting planned → TASK-tokenizer-based-prognosis-estimate.

