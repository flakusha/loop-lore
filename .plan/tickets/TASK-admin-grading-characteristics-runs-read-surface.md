<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Expose admin-only grading characteristics/runs read surface

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-model-rankings-history.md

**Summary:**

Add an admin-only, aggregate-only read surface for shadow grading runs and model characteristics. No raw prompts/content, no public endpoint, no drilldown into raw chats.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Shadow grading (T3/T4) is not operable or reviewable without an admin read surface. Existing admin analytics/telemetry patterns already provide the right posture (admin.system, aggregate-only, missing!=zero, no raw ids/payload).

**Evidence (file:line):**

- Existing admin aggregate route pattern: `src/routes/telemetry-llm-usage.ts:36-60` (aggregate row types), `:101-124` (`admin.system` gate + telemetry-disabled handling + window validation), `:128-170` (bounded scan, aggregate only, no event_data/user/chat on wire).
- Telemetry redaction/retention posture: `src/telemetry/service.ts:35-38,78-92`; `src/telemetry/cleanup.ts:21-48`.
- Admin analytics/harness surfaces: `src/frontend/alpine/admin-analytics.ts`, `src/frontend/alpine/admin-harness.ts`.
- Overlap caution: `TASK-admin-llm-execution-analytics-per-model-per-provider-rollups.md` is in progress per promotions doc; do not duplicate.

**Proposed change (minimal):**

git issue: ff3b995


- Add backend read endpoints (names TBD, e.g. `/api/telemetry/analytics/grading-characteristics` and `/api/telemetry/analytics/grading-runs`) that return aggregate rows only: model/provider/profile/tier/surface/task/context band, verdict/confidence/sample_count/error_rate/latency/cost/quality, rubric_version/window, join_confidence mix/counts.
- Enforce `admin.system` (or existing admin analytics permission used by equivalent routes), bounded window/limit, and explicit "unknown/missing" fields.
- No raw prompt/content, no commands/errors/paths, no user/chat/message ids, no raw telemetry event_data. Evidence refs omitted or replaced by counts/hashes only if ever shown.
- UI can be deferred to follow-up unless existing analytics panel can show a small table with no new tab/complexity.

**Files likely touched:**

- `src/routes/telemetry-grading.ts` (new) or narrow extension of `src/routes/telemetry-llm-usage.ts` (avoid if overlap risk)
- route registration
- `src/models/characteristics.ts` read helpers
- route tests
- optionally `src/frontend/alpine/admin-analytics.ts` minimal panel

**Acceptance Criteria:**

- [ ] Non-admin receives forbidden; admin receives aggregate-only JSON.
- [ ] Response contains no `event_data`, `user_id`, `chat_id`, `session_id`, `prompt`, `content`, `command`, `error_message`, raw `git_sha`, or raw path fields.
- [ ] Missing metrics are represented as missing/unknown, not zero.
- [ ] Bounded query/window caps are enforced.
- [ ] Empty state is explicit (no fake zeros).

**Verification:**

- Route unit/integration test for authz + response shape + redaction.
- `bun test` on new route test file; typecheck.

**Risks / anti-goals:**

- Risk: accidental PII leakage through evidence refs or debug fields. Mitigation: allowlist response schema + tests.
- Anti-goal: no drilldown into raw prompts/messages, no per-user leaderboard, no public endpoint.

**Dependencies:**

- Depends on `TASK-shadow-grading-runs-model-characteristics-schema.md`.
- Uses `TASK-shadow-post-hoc-grading-session-observations.md` outputs when available.
- Coordinate with in-progress `TASK-admin-llm-execution-analytics-per-model-per-provider-rollups.md` to avoid duplicate surfaces.

**Default-off / kill-switch / privacy:**

Admin-only. Surface should show "grading disabled/no data" when P1 off / no runs. Aggregate-only.

**Caveats:** TOCTOU: read surface reflects stored aggregates only. Security: allowlisted response shape; no raw ids/payload. Authorization: `admin.system` required. Parallelism: read-only. Partial failure: empty/no-data state explicit. Rollback: remove route. Stale state: windowed aggregates. Data races: none. Idempotency: read-only. Observability: standard route metrics only.

**Do not build:**

No new analytics platform, no CSV export of raw rows, no external webhook.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap1-2026-12-05.md` (T5)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md`
- `TASK-admin-llm-execution-analytics-per-model-per-provider-rollups.md` (overlap caution)
