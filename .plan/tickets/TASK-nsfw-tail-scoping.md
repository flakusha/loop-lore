<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: NSFW tail — 1.0.0 scoping

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Type:** Task
**Tags:** nsfw, gating, consent, moderation, 1-0-0, scoping
**Epic:** epic-nsfw-ui.md
**Caveats:** Security: the NSFW gate is a trust boundary — every mutating NSFW path must pass through it, and a bypass is a release blocker, not a bug. Authorization: consent is per actor pair and per action; consent granted for one action never carries to another. Auditability: gate decisions (allow/deny and reason) must be recorded through the existing gate logging (`src/middleware/nsfw-gate/logging.ts`). Partial failure: if the gate cannot evaluate (config/DB error) the mutation must be denied, not allowed. Rollback: the gate is additive middleware, so it can be tightened without a data migration. Stale state: consent and rating reads are per-request; a cached consent decision must not outlive the request. Observability: denials keep the existing reason codes (`src/nsfw/capability-gate.ts:30-37`).

**Summary:**

Scoping ticket for the "nsfw systems and gating" desirable item, now folded into the 1.0.0 release scope. The NSFW backend, the capability gate and the consent gate are shipped; what remains for 1.0.0 is closing the enforcement tail (age/consent on every mutating and sending path, one gate chokepoint) and stating what is explicitly deferred. This ticket scopes the tail — it does not build the deferred work.

**Context:**

Current state on dev (verified read-only at the worktree base):

- The NSFW route surface is shipped: `src/routes/nsfw/` (intimacy, body, consent, encounters, fantasies, location, seduction, shared).
- The canonical gate exists: `src/nsfw/capability-gate.ts:96` (`assertNsfwCapability`) — a thin throwing wrapper composing the middleware request gate, the intimacy threshold and the rating helpers (`:4-12`), with a machine-readable block reason set at `:30-37` (`access_denied`, `consent_not_given`, `action_not_consented`, `rating_blocked`, `intimacy_insufficient`).
- The consent choke point is `src/middleware/nsfw-gate/consent.ts:122` (`checkNsfwWithConsent`), re-exported at `src/middleware/nsfw-gate/index.ts:16`.
- It is already called on the sensitive paths: message send (`src/routes/messages/guards.ts:234`), the NSFW route layer (`src/routes/nsfw/shared.ts:106`), the generation layer (`src/generation/auto-gen/content-hooks.ts:105`), and intimacy mutations (`src/rpg/intimacy/service/actions.ts:57`).
- Age evaluation ships separately: `src/middleware/nsfw-gate/age.ts`; the moderation service surface ships at `src/nsfw/moderation-service/`.
- The UI epic is `In Progress` with mutating surfaces still open: `.plan/epics/epic-nsfw-ui.md` (status note lists action selection, consent dialog UI, partner selection and housing as open).
- Cross-system integration is a separate, unshipped matrix: `.plan/epics/epic-nsfw-integration-gaps.md:8` (Not Started), with the NSFW rows G6–G9 (housing, weather, social, disease) at `:50-53` and their checkboxes at `:234-252`.

"Done" for 1.0.0 means:

git issue: 87c1954


1. Every mutating NSFW path and every message send passes the capability/consent gate — including the paths still open in `TASK-server-enforce-age-nsfw-consent-on-send-and-on-participant-a.md` (age + consent on send and on participant add).
2. The gate has one chokepoint instead of scattered ad-hoc checks (`TASK-unify-nsfw-gate-domain-service-strangler-over-scattered-call.md`), with the spoof/misconfiguration audit closed (`TASK-nsfw-gate-gaps-performedby-spoof-audit-target-misconfig-disa.md`).
3. The assistant path is filtered before generation (`TASK-assistant-nsfw-api-prefiltering.md`) and the egui client honours the same consent gate (`TASK-EGUI-NSFW-CONSENT-GATE.md`).
4. Moderation and audit surfaces (flags, appeals, preferences, moderation actions) ship as shipped; no new moderation product surface is added in 1.0.0.

Explicit non-goals:

- Cross-system NSFW integration gaps G1–G9 — housing/weather/social/disease couplings (`epic-nsfw-integration-gaps.md:50-53`) stay post-1.0.0.
- The moderation-priority epic's roadmap and new moderation tooling (`epic-nsfw-moderation-priority.md`, Not Started).
- New NSFW gameplay mechanics (`epic-nsfw-game-mechanics.md`, Not Started) beyond what ships today.
- The open UI mutating surfaces of `epic-nsfw-ui.md` (action selection, consent dialog, partner selection, housing) beyond the consent-gate part that 1.0.0 needs for the egui client.

Non-duplication rationale — existing tickets checked and why they do not cover this:

- `TASK-server-enforce-age-nsfw-consent-on-send-and-on-participant-a.md` (Not Started): one enforcement gap (age + consent on send/participant add).
- `TASK-unify-nsfw-gate-domain-service-strangler-over-scattered-call.md` (Not Started): one architectural cleanup (single chokepoint).
- `TASK-nsfw-gate-gaps-performedby-spoof-audit-target-misconfig-disa.md` (Not Started): one audit (spoofed `performedBy` / misconfigured targets).
- `TASK-assistant-nsfw-api-prefiltering.md` (Not Started): one surface (the assistant API).
- `TASK-EGUI-NSFW-CONSENT-GATE.md` (Not Started): one client (egui).
- `TASK-nsfw-consent-grant-route-missing.md` (Done), `TASK-nsfw-body-state.md` (Done), `TASK-nsfw-housing-management.md` (Done), `TASK-nsfw-read-only-status-panel.md` (Done), `TASK-nsfw-alpine.md` (Done), `TASK-nsfw-intimacy-interface.md` (Done), `TASK-nsfw-frontend-integration.md` (Done): shipped work, nothing left to scope.
- `TASK-nsfw-cross-cutting-integration.md` (Done): the cross-cutting integration ticket is closed.
- `epic-nsfw-ui.md` (In Progress), `epic-nsfw-capabilities.md` (In Progress), `epic-nsfw-integration-gaps.md` (Not Started), `epic-nsfw-moderation-priority.md` (Not Started), `epic-nsfw-game-mechanics.md` (Not Started): the owning epics — they carry the roadmap, not the 1.0.0 cut; the two In Progress epics are linked here as owners.

**Acceptance Criteria:**

- [ ] The five enforcement tickets listed above are all Done, and each of the mutating NSFW paths plus the message-send path is listed in this ticket's evidence with the gate it passes (`src/nsfw/capability-gate.ts:96`, `src/middleware/nsfw-gate/consent.ts:122`).
- [ ] A gate-denial regression case exists for each mutation family (intimacy, encounters, seduction, fantasies, body, location) and for a message send — each asserting the reason code from `src/nsfw/capability-gate.ts:30-37`.
- [ ] A gate-evaluation failure (DB/config error) denies the mutation rather than allowing it, covered by a test.
- [ ] The 1.0.0 release notes list the NSFW surfaces in scope and state that cross-system integrations (housing/weather/social/disease) and new moderation tooling are not in 1.0.0.
- [ ] `epic-nsfw-integration-gaps.md` G6–G9 rows are annotated as post-1.0.0, so the matrix is not read as 1.0.0 scope.