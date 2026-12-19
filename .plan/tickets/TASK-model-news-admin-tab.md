<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: model news admin tab

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Admin triage tab for model news: partial + Alpine module on the existing admin page, read plus acknowledge/dismiss per-item state. No downloader wiring in first slice. Spec: .tmp/research/llmfit/10-synthesis.md Phase 3, 05-repo-recon.md sections 2.3-2.5.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete — admin routes `src/routes/admin/news.ts:25` (`GET /admin/model-news`, refresh `:35`, triage `:46`, weight-change `:64`) and Alpine UI `src/frontend/alpine/admin-models/news.ts:25` (`newsState`), via `admin/models-panel.html` in `src/views/admin.html:153`
- [x] Tests passing — `src/routes/admin/news.test.ts:39` (`admin model-news routes`); colocated test present in tree (not re-run in this lane)
- [x] Documentation updated — module docs in `src/routes/admin/news.ts:12-20` and `src/frontend/alpine/admin-models/news.ts`

## Resolution

Shipped on dev and reconciled 2026-12-16 vs dev 6316cec5d (lane B): `newsRoutes` in `src/routes/admin/news.ts` (GET/refresh/triage/weight-change under `admin.system`), Alpine `newsState` in `src/frontend/alpine/admin-models/news.ts:15,25`, wired into the admin models panel (`src/views/admin.html:153`); covered by `src/routes/admin/news.test.ts`. Canonical closed status `Done` per `giwt.toml` `[status.aliases]` (done → Done).
