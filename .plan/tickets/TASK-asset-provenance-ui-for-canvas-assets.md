<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Asset provenance UI for canvas assets

**Status:** Postponed
**Priority:** low
**Effort:** Small

**Summary:**

Surface provenance metadata for canvas sprites and audio once the unshipped asset-provenance ledger becomes readable. Extend the existing metadata strips with provider, model, seed and prompt hash; display metadata only, never asset bytes or prompt/content text.

**Context:**

Emotion-avatar variant rows show only thumbnail, label, emotion and re-roll (`src/components/character/emotion-avatars-panel.html:82-92`), the job table shows id/status/progress/emotions (`:102-139`), and the asset preview shows filename/mime/size/dimensions/visibility/source/tags (`src/components/asset-preview-modal.html:85-109`) but no provenance. The seed is request-only in the UI (`emotion-avatars-panel.html:45-53`, `src/frontend/alpine/actor-emotion-avatars.ts:49-56`) yet recorded in job payloads (`src/characters/services/emotion-avatar-service/job-records.ts:20-30`). The backend ledger ticket `.plan/tickets/TASK-asset-provenance-ledger-for-generated-assets.md:27-36` owns the table and read contract but has no UI criterion and is still Not Started; that ledger is the unblock condition, so this ticket is Postponed. Encrypted-chat prompts stay hashed per that ticket.

**Acceptance Criteria:**

- [ ] The provenance ledger read API exists (linked ticket past Not Started) before UI wiring; the canvas UI consumes it without adding a table or route.
- [ ] Generated canvas sprite/audio variants show provider, model, seed and prompt hash and link to their generation job when a provenance row exists; uploaded assets show no provenance row.
- [ ] The display extends the existing metadata strips at `emotion-avatars-panel.html:82-92` and `asset-preview-modal.html:85-109`; no asset bytes, raw prompt or message content are transferred to the UI.
- [ ] Encrypted-chat provenance remains hash-only; targeted UI tests and `typecheck:frontend` pass.

**Epic:** .plan/epics/epic-asset-platform-capabilities.md
**Related:** .plan/tickets/TASK-asset-provenance-ledger-for-generated-assets.md, .plan/tickets/TASK-generation-fact-capture-at-queue-time.md, .plan/tickets/TASK-image-backends-x-gallery-provenance-filter-backend-attributi.md
**Caveats:** Postponed until the unshipped ledger lands; metadata only, no asset bytes/prompt content; encrypted prompts stay hashed; TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability.
**Evidence:** src/components/character/emotion-avatars-panel.html:82-92,102-139; src/components/asset-preview-modal.html:85-109; src/characters/services/emotion-avatar-service/job-records.ts:20-30; .plan/tickets/TASK-asset-provenance-ledger-for-generated-assets.md:27-36; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §10.
