<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add bounded anonymized grading report export (local, aggregate-only)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-model-rankings-history.md

**Summary:**

Define and generate a local-first, versioned, anonymized/aggregate-only grading report for operator review or controlled sharing. No network upload, no raw logs/prompts.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Gap 1 includes "publicly available or private anonymized analysis" as an input to grading. Today there is no safe, bounded export shape; ad hoc sharing risks leaking operational/private data from exec logs, queue prompts, telemetry rows, or FIXED notes. We need a report contract before any external sharing.

**Evidence (file:line):**

- Sensitive sources: exec-log operational fields (`src/harness/exec-recorder.ts:141-175`, `src/harness/types.ts:63-117`), queue `prompt`/`error_message` (`src/db/migrations/001_core.ts:349,359`), generation_attempt `error_message`/`partial_content` (`src/db/migrations/007_generation_assets.ts:163,172`), telemetry hashed/capped but still internal (`src/telemetry/service.ts:35-38,78-92`).
- Existing aggregate-only pattern: `src/routes/telemetry-llm-usage.ts:12-18,43-60,101-124`.
- Existing local operational JSON artifact pattern: `src/cron/jobs.ts:357-383` writes `.tmp/rsi/failure-clusters-<date>.json` (local-only, non-public; note: contains tool names - export must be stricter).
- Gap doc §3.5 defines public/private/internal classes and redaction rules (`.tmp/research/model-grading-autorouting-gaps-2026-12-05.md`).

**Proposed change (minimal):**

git issue: e2daf3d


- Define a versioned local JSON report schema (e.g. `grading-report/v1`) generated from T3/T4 aggregates only.
- Export path local-first (e.g. `.tmp/grading/` or operator-selected path); no network upload, no auto-publish.
- Enforce allowlist fields: rubric_version, window, generated_at, model/provider/profile/tier/surface/task/context_band, sample_count, verdict/confidence, rates/latency/cost aggregates, join_confidence_mix, missing/unknown counts.
- Apply k-anonymity/sample floor before including a bucket (`sample_count >= N`, default aligned to `MIN_SAMPLE_FLOOR=30` where applicable); suppress small buckets.
- Redact/omit evidence refs by default; if retained internally, hash/salt ids and keep non-public.

**Files likely touched:**

- `src/models/grading-report.ts` (new pure formatter)
- `src/models/grading-report.test.ts` (new)
- optional CLI/admin action to write local file (not HTTP public)

**Acceptance Criteria:**

- [ ] Report contains only allowlisted aggregate fields; forbidden keys absent (prompt/content/thinking/tool args/command/error_message/paths/git/pid/user/chat/session ids/raw event_data).
- [ ] Buckets below sample floor are suppressed or labeled suppressed (no small-sample leak).
- [ ] Missing metrics remain unknown/missing, never coerced to zero.
- [ ] Output is deterministic for same input + rubric/window.
- [ ] No network/upload side effect; local file write only when explicitly invoked.

**Verification:**

- `bun test src/models/grading-report.test.ts` with fixtures containing sensitive fields to prove redaction/suppression.
- Typecheck.

**Risks / anti-goals:**

- Risk: "anonymized" aggregates can still be identifying in small buckets. Mitigation: sample floor + suppression + coarse windows.
- Risk: operator confusion between private and public-safe reports. Mitigation: explicit `classification: private|public-safe` field and stricter default.
- Anti-goal: no external upload, no telemetry exfiltration, no raw log bundle, no prompt corpus export.

**Dependencies:**

- Depends on `TASK-shadow-grading-runs-model-characteristics-schema.md`.
- Preferably after `TASK-shadow-post-hoc-grading-session-observations.md` produces real aggregates.
- Can be designed in parallel with `TASK-admin-grading-characteristics-runs-read-surface.md` but merge after schema stabilizes.

**Default-off / kill-switch / privacy:**

Explicit operator action only; local artifact first. P1 kill-switch applies if report generation is later wired as a job (avoid that).

**Caveats:** TOCTOU: report is a snapshot of aggregates at generation time. Security: allowlist + sample-floor suppression; no raw sensitive fields. Authorization: local/operator action only. Parallelism: pure formatter. Partial failure: no partial public publish. Rollback: delete artifact/command. Stale state: report carries window/rubric/generated_at. Data races: none. Idempotency: deterministic output. Observability: local file path only.

**Do not build:**

No SaaS upload, no background sync, no "share button", no raw evidence bundle.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap1-2026-12-05.md` (T6)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §3.5
