<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: EPIC release-1.0.0

**Status:** In Progress
**Priority:** high
**Effort:** Medium

**Caveats:** TOCTOU: n/a, planning tracker. Security: n/a. Authorization: operator decides open questions. Parallelism: theme tickets proceed in sequence per roadmap §6. Partial failure: themes land independently. Rollback: n/a. Observability: this ticket tracks the six theme issues.

**Summary:**

Release 1.0.0 roadmap tracker. Thesis: an operator can install loop-lore, gate who runs what, import characters without silent loss, and run chat from a phone browser — with a finalize cadence fast enough to ship fixes the same day.

Theme tickets (this release scope):

1. TASK-1-0-0-theme-1-operator-correct-agentic-runtime-harness-ladde.md (issue 174eca7)
2. TASK-1-0-0-theme-2-card-portability-without-silent-loss-import-ex.md (issue 442dc3b)
3. TASK-1-0-0-theme-3-chat-as-the-product-scripting-lite-product-res.md (issue 97b0aae)
4. TASK-1-0-0-theme-4-mobile-ready-web-without-a-native-package.md (issue c137c78)
5. TASK-1-0-0-theme-5-frontend-completion-against-shipped-backends-c.md (issue bd1d1e4)
6. TASK-1-0-0-theme-6-release-cadence-fast-trustworthy-finalize.md (issue 0d91828)

GAP tickets (2026-11-11):

1. TASK-1-0-0-gap-unified-cross-surface-omni-search.md (issue 9d90969) — Done
2. TASK-1-0-0-gap-sd-cpp-local-image-wiring-as-owned-scope.md (issue 4bd966e) — Done for the owned discovery/setup/failover slice; listed remainders are separate tickets. (Note 2026-12-10: ComfyUI auto-start and image-edit provider already on dev; sd.cpp matting post-1.0.0 per operator ruling.)
3. TASK-1-0-0-gap-verify-multi-assistant-and-multi-llm-chat-rows.md (issue 2f405b6) — Done (2026-12-10): variants selectable; validation-harness setter shipped (`src/frontend/pages/new-chat/submit.ts:123-132`) and picker actor-kind filter shipped (`src/frontend/actor-kind.ts:26-39`)
4. TASK-1-0-0-gap-backup-restore-before-1-0-0-required-unstarted.md (issue 942d357) — Done; HTTP layer (`src/routes/admin/db-backup.ts`), scheduling (wired) and admin panel landed on dev — item CLOSED 2026-12-10 per operator ruling
5. TASK-1-0-0-gap-vn-custom-typeable-choices.md — Done; closes the VN Required line's custom-typeable leg (typed question answers + typed branching actions, provenance-flagged; branch vn-free-text-choices)
6. TASK-1-0-0-gap-omni-search-frontend-consumer.md (issue 91d9e08) — Done; Alpine search callers and the browser flow use the unified endpoint.
MFA (deferred-then-approved 2026-11-11): TASK-1-0-0-mfa-email-messenger-code-channel-first-metaapplication.md — Done for email/messenger code delivery; TOTP later. Dedicated operator docs now exist (`docs/guide/mfa.md:4-32`); the earlier "still absent" note was stale.
Flavors hermes/openclaw (IN decision 2026-11-11): in dev — entries at `src/integrations/harness/provider-tos.ts:83` (hermes) and `:92` (openclaw), both api+local ungated; no flavor tickets needed.

Baseline (refreshed 2026-11-18): `package.json` and `CHANGELOG.md` are at 1.0.0; zero git tags (tagging stays an operator decision). Epic/ticket status counts are recomputed with `bun run plan:status` rather than pinned here.
2026-12-31 post-landing status note (dev `c23ffc3ac`): theme-6 harness/gate tooling advanced materially — cache-layer C1-C4 (`2b578a10e`, `017937c46`, `e4dc00ec4`, `945a28317`), check-report digest/query (`6d1de963a`), read-only worktree status/preflight (`0ab6cd95a`, `7e8f76c31`), hook contract v1 (`6fc84bf9a`), scratch manifest/prune (`b6744bf29`), harness doctor (`bf6104323`), transcripts search/export + one admin panel (`d8a2f7e8d`, `ab2e1f5d8`), plus autoStart image dispatch (`747bd8837`), OpenSCAD route (`3b038f59c`), opt-in `ll_cosine_topk` (`80340dbff`), TTS cap/voices (`2728a703d`, `54559b91a`), spoiler-free reads (`a363f1932`) and TUI command waves. Caveat: 11 force-linear finalizations skipped Steps 2-3 gates, so full `bun run check` / coverage-floor / jscpd ratchet were not verified on dev; operator decisions above remain open. Detail: `TASK-reconcile-full-1231-landing-actualization.md`, `FIXED-finalize-next-1231e.md`.

Sequencing: theme 1 ladder rung (a) blocks all theme-1 3.3 features; theme-5 UI lands behind the finalize wave (p0-battle-ui, world-mgmt-gaps, edge-case-tests-20261101, synthetic-qa-capture); theme-2 tag routing ships in the normalizer lane; theme-4 PWA shell precedes budget work; theme-6 research-only.

Open questions for the operator:

1. Version/tag policy: package.json + CHANGELOG are at 1.0.0; creating the git tag remains the operator's call.
2. Which Not-Started epics are explicitly OUT of 1.0.0? Partially settled by `TASK-decide-1-0-0-epic-scope-exclusions.md` (2026-11-19): local multi-instance IN (bounded to isolation), gallery backlog OUT, relay/swarm node mode and remote federation OUT. The remaining OUT slug list, and the owners of the included epics that stay open, are still operator input.
3. Status-vocab enforcement: hard gate now or advisory until R1 cleanup?
Resolved items 4–7 are recorded in the decision log below; only operator-owned items remain open here.

## Decision log (2026-11-19)

- Gemini Decision 1 adapter: **post-1.0.0**. It is a remote API (`generativelanguage.googleapis.com/v1beta/decisions`, `x-goog-api-key`), not a local model and not a config-only change — the current decision client is loopback-only and unauthenticated. Keep `llama-swap`/`d3-2b` as the 1.0.0 decision oracle; file a `FEAT` before building a Gemini adapter.
- Credential/availability-gated live e2e tiers: **not strict per-run release gates**. The OpenRouter embed/rerank/TTS default model ids are gone from the current free catalog; those tiers run only when credentials and live models are available. The stale defaults are a followup, not a release blocker.
- Push/tag timing: **deferred to a later operator session**. `dev` stays unpushed and untagged.
- QA e2e subset: **required/blocking**. `tests/e2e/flows/browser/qa-subset.txt` (7 critical-path specs) is the 1.0.0 release gate; `e2e - browser (qa subset)` was flipped from advisory to blocking in `scripts/check/parallel/gate-table.mjs`. Credential/availability-gated live tiers remain advisory; SMK/chatState skips stay explicitly documented as blocked.
- Ticket index split: **required before 1.0.0**. Follow-up implementation ticket filed; giwt sync-tooling sharding is an upstream prerequisite. Until it lands, `index.json` stays the single tracked snapshot.
- Thin-client mobile: **confirmed**. The shipped `/api/v1` + SSE thin client is the 1.0.0 mobile answer; theme 4 stays verification-only, no native package.
- API version: **frozen independent v1**, additive-only; route-level 501 stubs for planned v1 APIs (openapi validate/diff/changelog, tasks family) plus ADR `ADR-api-version-v1.md`. Product SemVer and API version remain decoupled; breaking changes require a new major API surface.
- Still open before scope can close: the explicit Not-Started epic OUT slug list — `TASK-decide-1-0-0-epic-scope-exclusions.md` recorded a partial ruling on 2026-11-19 and deliberately did not invent the remaining slugs. Dedicated MFA operator docs are no longer missing: they shipped (`docs/guide/mfa.md:4-32`).
- Remaining operator items (status-vocab enforcement, actor-kind verification, init-image affordance, H18 path hygiene) stay deferred per their existing tickets.

## Decision log (2026-12-10)

- (1.1) Ticket-index split: **stays REQUIRED for 1.0.0** (supersedes the SCHEDULE phrasing). Upstream giwt shard support is the scheduled prerequisite, tracked as a cross-repo lane; `TASK-split-ticket-index-before-1-0-0.md` records it.
- (1.2) Status vocabulary: **migrate all tickets to the 6-token status enum, then hard gate**. Migration first (sibling lane), enforcement gate after the enum lands.
- (1.3) Theme-5 contract gate AC6: **DESCOPED from 1.0.0**. Note added on the theme-5 ticket; AC box left unticked.
- (1.4) Encryption-at-rest default: **flips to `standard`, SMK required** (implementation lane `t1-encryption-flip-1210`; startup warnings included).
- (1.5) "Transient" travel: **left undefined for 1.0.0** — no spec, no blocking ticket; the Required line keeps the note only.
- (1.6) Assistant→char impersonation: **REQUIRED and being implemented** (operator correction; earlier "not required" answer was an error). Lane `t1-assistant-impersonation-1210`.
- (1.7) Backup HTTP layer: **CLOSED** — `src/routes/admin/db-backup.ts` (download/upload/restore routes) landed on dev, scheduler wired (`src/resource/backup-scheduler.ts` + `src/cron/boot.ts`), admin panel landed; follow-up ticket `TASK-backup-download-upload-scheduling-and-admin-panel-follow-up.md` is Done.
- (1.8) TOTP: **BUILD for 1.0.0 per operator ruling 2026-12-10** — implemented in lane `t1-mfa-totp-1210` (commit `4668b700b`): enroll/confirm/verify/disable + recovery codes, migration 037; WebAuthn remains a separate open AC.
- (1.9) sd.cpp: **ComfyUI auto-start and the image-edit provider are already on dev**; sd.cpp matting is **post-1.0.0**.
- (1.11) Middleware: **BUILD for 1.0.0 per operator ruling 2026-12-10** — lane `t1-middleware-openlow-1210` (commit `3d8c60250`): M3 already fixed on dev, M8/M9 fixed; M7 (client-controlled request ids as idempotency keys) left unchanged as a shipped contract — operator decision pending.

Related: .tmp/research/release-1.0.0-roadmap.md

## Folded post-1.0.0 items into 1.0.0 (2026-12-11)

Operator directive 2026-12-11: the items previously ruled post-1.0.0 are now FOLDED INTO the 1.0.0 release scope. This supersedes the "post-1.0.0" rulings recorded in the 2026-11-19 decision log (Gemini Decision 1 adapter, relay/swarm node mode, gallery backlog) and the Desirable-list rows for db slicing/sharding, gaming mechanics, 2d/3d content, 2d/3d canvas, wasm egui, rpg rules and nsfw. Scope below is recorded by ticket slug; each lane owned its own file.

| item | ticket slug | landed on dev | state |
| ---- | ----------- | -------------- | ----- |
| 4.1 Gemini Decision 1 remote adapter | `FEAT-gemini-decision-1-remote-adapter.md` (issue d6a9162) | `a21ff8dbd` | filed; build still blocked on the credential + transport lane (no implementation) |
| 4.2 relay/swarm residual | `FEAT-relay-swarm-node-mode.md` (issue f308ebc) | `7b72cf8d5` + `f1ca03c80` / `54ec95c36` / `7bf875ab4` | relay content-plane 403 guard + test landed on dev; residual ACs re-scoped |
| 4.3 gallery family | `TASK-gallery-download-review.md`, `TASK-gallery-fuzzy-search-pagination.md`, `TASK-gallery-editor-structured-ui.md`, `TASK-gallery-review-approval-queue.md`, `TASK-gallery-generation-linkage-wiring.md`, `TASK-gallery-set-and-3d-surface.md`, `TASK-gallery-review-minors-sweep-*` | `51be11b29` | re-scoped to 1.0.0; no new tickets |
| 4.4 DB slicing/sharding | `TASK-db-slicing-sharding-scoping.md` (issue 3a738c8) | `6cadeb437` | scoping ticket filed; strategy A recommended, strategy C out of 1.0.0 |
| 4.5 remainder subitems | `TASK-wasm-egui-scoping.md` (issue 4697fa5), `TASK-2d-3d-content-and-canvas-scoping.md` (issue 1c6e074), `TASK-rpg-rules-scoping.md` (issue d088a37), `TASK-nsfw-tail-scoping.md` (issue 87c1954) | `7c4b7ebb3` | four scoping tickets filed; RenPy stays Done and was not refiled |

Ticket-index state: `bun run plan:sync` reports the index in sync after these landings. The six plan-only tickets that carried no git issue were given one by `giwt sync --fix --import` (`d6a9162`, `1c6e074`, `3a738c8`, `87c1954`, `d088a37`, `4697fa5`). `.plan/tickets/index.json` itself is regenerated post-merge on dev because giwt defers index writes in linked worktrees.

## Operator-approved scope (2026-11-11)

Required (32, grouped) — verbatim at .tmp/intercom/RELEASE-1.0.0.md:
- Chat scenarios + assistant: user x user/users/llm/llms mixes; 1 + multi-assistant chat.
- Messages + branching: reaction, management, branching, branch-merge mechanics.
- VN mode: VN mode + story generation with limited/custom-typeable choices.
- Users + setup: multi-user + permission gating + solo 1-user; out-of-box config + empty-state recovery.
- Memory + context + privacy: chat/harness memory + linkage/drop/search; rotation/invisible compaction; msg compression/encryption-at-rest + access gating.
- World + lore: location/locationless + transient travel + fractal locations; lore/memories/event propagation. (Note 2026-12-10: "transient" travel left undefined for 1.0.0 per operator ruling — decision log.)
- Characters + impersonation: full character system (create/edit/emotion/state/stats/specs/loadouts/ref/voice/greeting); world-level memories; user->char + assistant->char impersonation. (Note 2026-12-10: assistant→char impersonation is REQUIRED and being implemented per operator ruling — decision log.)
- Platform tail: gallery (frontend/caption/metadata/assistant-loop/download/encrypt); search utilities; llama-swap local LLM + sd.cpp/comfyui; RSI + ACP/SDK harness + consent; grading/autoroute; orchestration; web+TUI; settings; backup/recovery; logging; image/audio gen.

Desirable (11): fast finalize/gates; db slicing/sharding; gaming mechanics; engine export/RenPy; 2d/3d content; 2d/3d canvas; wasm egui; rpg rules; compacted migrations; nsfw; multi-instance federation.

GAPs: unified omni-search (no epic); sd.cpp wiring (partial); multi-assistant/multi-LLM rows unverified; instance-level memory (deferred).
Missed-5: MFA decision; i18n gate; e2e/QA subset; API versioning pin; backup/restore mismatch.
Related: .tmp/intercom/RELEASE-1.0.0.md (operator lists verbatim).

### Epic linkage (header `**Status:**` verified 2026-11-11; drift noted inline)

- Chat scenarios + assistant: epic-chat-variants-taxonomy.md (Done) + epic-group-chat.md (In Progress). GAP: multi-assistant/multi-LLM rows unverified → TASK-1-0-0-gap-verify-multi-assistant-and-multi-llm-chat-rows.md (2f405b6).
- Messages + branching: epic-conversation-branching.md (header Not Started — DRIFT: all 3 body ACs checked with shipped code `src/chat/service/branch-merge.ts` + migration 047; effective Shipped) + epic-frontend-emoji-reactions.md (In Progress).
- VN mode: epic-visual-novel-mode.md (In Progress; 5 VN tickets re-synced Done → In Progress per 2026-10-18 adjudication).
- Users + setup: epic-auth-access.md (In Progress) + epic-guest-access.md (In Progress) + epic-first-run-auto-setup.md (In Progress — core first-boot legs shipped: promotion, setup-state, init alias, readiness line; reconciled 2026-12-10) + epic-configs-path-resolution.md (Not Started).
- Memory + context + privacy: epic-memory-knowledge-systems.md (In Progress) + epic-memory-propagation.md (In Progress, first slice) + epic-chat-context-optimization.md (Not Started) + epic-chat-privacy.md (Not Started) + epic-crypto.md (In Progress) + epic-encryption-workflow.md (In Progress).
- World + lore: epic-world-locations.md (Not Started) + epic-fractal-locations.md (Done) + epic-lore-knowledge.md (In Progress).
- Characters + impersonation: epic-character-core-system.md (In Progress) + epic-impersonation.md (In Progress).
- Platform tail: gallery epic-frontend-gallery.md (Done) + epic-asset-transform-metadata.md (In Progress); search has no dedicated epic — closest: epic-rag-retrieval.md + epic-rag-ui.md (both Not Started); the shipped search work is tracked by the GAP ticket (9d90969); llama-swap epic-llama-swap.md (In Progress); sd.cpp inside epic-local-process-swarm.md (Not Started, partial) vs comfyui epic-comfyui-plugin.md (In Progress) → GAP (4bd966e); harness RSI epic-recursive-self-improvement.md (Not Started) + ACP epic-external-harness-acp.md (In Progress) + epic-agentic-integration-mcp-acp.md (In Progress); grading epic-model-rankings-history.md (Not Started); web+TUI epic-terminal-ui.md (In Progress); settings epic-frontend-settings.md (Done); backup epic-database-backup-recovery.md (In Progress) + epic-db-asset-snapshot-recovery.md (Not Started) → GAP (942d357); logging epic-logging.md (In Progress); image/audio epic-image-video-scenario-studio.md (Not Started) + epic-audio-video-sound.md (Not Started) + epic-assistant-entity-access.md (In Progress).

### Verification reconciliation (2026-11-18 closeout)

- Done with landed code: F7 migration serialization (`7dec974bb`), bind-first port conflict (`ddc22e015`, `b9adbc2a1`), Postgres honesty warning (`ab543ecb9`), the three harness-queue BUGs (H1/H16/H17), omni-search route + frontend, sd.cpp/ComfyUI owned setup slice, backup/restore + operator docs (`60e34f035`), MFA code channel + factor enrollment, age-gate audit, VN custom-typeable choices.
- Contradictory “no fix present / stays Not Started” notes removed from the three harness-queue BUG tickets; their original verification notes now match the Done status.
- `TASK-1-0-0-gap-verify-multi-assistant-and-multi-llm-chat-rows.md` flipped to Done (2026-12-10): both formerly open legs shipped — validation-harness setter (`src/frontend/pages/new-chat/submit.ts:123-132`) and picker filter (`src/frontend/actor-kind.ts:26-39`); see the GAP ticket status notes.
- New tickets filed from the audit: `FEAT-relay-swarm-node-mode` (Desirable/post-1.0.0), `TASK-wire-scenario-into-model-role-autoroute` (Required autoroute leg), `TASK-expose-validation-harness-name` (variants follow-up).
- Index hashes for the three new tickets are deferred by `giwt sync --fix` in this linked worktree and regenerate post-merge on the target branch; no hand-edits to `.plan/tickets/index.json`.
- MFA's “Documentation updated” AC is now checked — the dedicated operator docs section exists (`docs/guide/mfa.md:4-32`); the earlier “no dedicated operator docs section exists yet” note was stale.
- Rerank routing was NOT already covered by `reranking > aux > general`: at filing time there was no `reranking` task signal, rerank never called `resolveModelRole`, and `general` is an autoroute scenario, not a fallback role. Filed `FEAT-dedicated-rerank-model-role-and-task-signal-with-aux-general.md` (d195a7c); it has since shipped (`src/generation/routing/task-signal.ts:22,54-56`, `src/memory/rerank.ts:66-78`).
- New 2026-11-18 audit tickets (git issues created, ticket index synced): `BUG-moderator-hidden-message-readable-by-direct-id-in-public-cha.md` (5113af5), `BUG-memory-semantic-floor-evaluated-against-reranker-scores.md` (e7fa219), `BUG-admin-db-restore-validates-only-sqlite-header.md` (29d1529), `TASK-remove-injected-defaults-from-key-mechanic-enums.md` (2b99d96), `TASK-desired-context-window-and-promote-pruned-messages-to-memory.md` (3e9a8e5), `TASK-composer-up-down-recall-of-prior-typed-text.md` (dd0970d), `TASK-render-stored-chat-background-on-standard-chat-surface.md` (9c69f09), `TASK-close-remaining-release-gate-debt.md` (65a5e31), `TASK-reconcile-1-0-0-tracker-and-ticket-statuses-with-shipped-cod.md` (a9012f2), `TASK-instance-path-hygiene-close-f18-h4-h5.md` (c5b2746), `TASK-admit-external-agent-to-worktree-confined-repo-check.md` (fde2df0), `TASK-test-unified-search-admin-scope-and-partial-failure.md` (13c2ea3), `TASK-relevance-aware-memory-decay-and-tunable-injection-policy.md` (c233bc9).
- Missed-items follow-up: `BUG-delete-all-data-calls-nonexistent-delete-users-me-route.md` (8d44816) closes the shipped high-priority settings action that calls a nonexistent DELETE route; `TASK-re-enable-stale-skipped-browser-e2es-for-shipped-fixes.md` (02b410d) closes the live e2e/QA residue of Missed-5. The two genuinely blocked skips (SMK secret, chatState init) stay under their existing Not-Started tickets.
- DX proposal (post-1.0.0, consider/decline): generate `reference/api.md` from the already-served `/api/v1/openapi/json` spec in `docs:build`; production routes need `detail`/`description` annotations first or the generated pages are hollow.
- Operator approvals 2026-11-18: honkbox support desired in this release; img2img init-image plumbing approved; route annotations plus OpenAPI reference regeneration approved; gallery enhancement backlog labelled post-1.0.0; i18n epic statuses reconciled; blocked browser skips tracked.
- New approval-backed tickets: `FEAT-honkbox-capability-descriptor-registry-and-feature-gate-help.md` (55f8fd5), `TASK-check-validate-and-verify-composer-commands-with-undefined-s.md` (b160346), `TASK-full-chatprivacy-model-profile-behind-a-documented-default.md` (d88966b), `TASK-backup-download-upload-scheduling-and-admin-panel-follow-up.md` (cd35549), `TASK-mfa-dedicated-operator-documentation.md` (26384e0), `TASK-natural-language-picture-of-the-character-dispatches-to-avat.md` (6e2d4a2), `TASK-persist-generated-image-as-chat-background.md` (2b21d43).
- Existing tickets refreshed rather than duplicated: honkbox capability premise (stale BLOCKED removed, URL/DTO corrected), `TASK-img2img-init-image-plumbing.md` moved Blocked -> Not Started on operator approval, OpenAPI reference ticket fields captured, `FEAT-2026-009` scoped, `epic-frontend-internationalization.md` marked Done, gallery backlog labelled post-1.0.0. The two blocked browser skips stay on `TASK-provide-smk-secret-in-browser-test-server-config-so-key-gene.md` and `TASK-browser-chatflow-upload-deferred.md`.
- Closed with landed code and verification notes on 2026-11-18: `BUG-moderator-hidden-message-readable-by-direct-id-in-public-cha.md` (`23e89fdca`), `BUG-memory-semantic-floor-evaluated-against-reranker-scores.md` (`73209dc56`), `BUG-admin-db-restore-validates-only-sqlite-header.md` (`23e89fdca`), `BUG-delete-all-data-calls-nonexistent-delete-users-me-route.md` (`d22bfa7bd`). Git issues auto-closed on the Done markers; index synced in `b2f155c93`. Delete-all scope deliberately excludes worlds/personas/assets/API keys/notifications per the ticket; dedicated MFA docs stay as the new follow-up ticket.

### Followup coverage (2026-11-18 audit)

- Decisions filed: `TASK-decide-1-0-0-epic-scope-exclusions.md` (90b91fc), `TASK-decide-ticket-index-split-timing.md` (fc7c398), `TASK-decide-api-version-pin-and-adr.md` (1e287f3), `TASK-decide-1-0-0-qa-e2e-subset.md` (76bc07f).
- Verification filed: `TASK-verify-actor-kind-participant-filter.md` (6438f76), an open leg of `TASK-1-0-0-gap-verify-multi-assistant-and-multi-llm-chat-rows.md` (2f405b6).
- Scope/polish filed: `TASK-add-init-image-attachment-affordance.md` (4d84a63), scoped against `TASK-img2img-init-image-plumbing.md`; `TASK-close-multi-instance-h18-path-hygiene.md` (6d125d3), scoped against `TASK-instance-path-hygiene-close-f18-h4-h5.md` (c5b2746).
- Existing homes confirmed (no duplicate filing): status-vocab `TASK-ticket-status-enum-and-migration.md` (5af9ef9), mobile `TASK-1-0-0-theme-4-mobile-ready-web-without-a-native-package.md` (c137c78), API mechanism `TASK-openapi-specification.md` (ad49660), i18n `TASK-i18n-locale-completion.md` (270c4fb), e2e gate `TASK-browser-suite-release-gate-wiring.md` (6465282), backup UI `TASK-backup-download-upload-scheduling-and-admin-panel-follow-up.md` (cd35549), MFA docs `TASK-mfa-dedicated-operator-documentation.md` (26384e0), rerank `FEAT-dedicated-rerank-model-role-and-task-signal-with-aux-general.md` (d195a7c), release-gate debt `TASK-close-remaining-release-gate-debt.md` (65a5e31).
- Required-scope epics already have implementation tickets; desirable items are tracked at epic level. No new epic-level tickets were filed for items that already have a home.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
