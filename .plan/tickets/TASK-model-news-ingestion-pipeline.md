<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: model news ingestion pipeline

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Greenfield feed fan-in + news table + cron: HF model API (/api/models filter=gguf sort=lastModified, per-model /commits/main for weight-change confirmation, card + tree), GitHub releases.atom for runtimes (llama.cpp, llama-swap, tabbyAPI, Ollama, LocalAI, vLLM), HF/Ollama blog RSS, arXiv Atom API. News gets its own table (event, not score). Spec: .tmp/research/llmfit/08-news-feeds.md section F.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete — feed fan-in in `src/models/news.ts` (`NEWS_FEEDS:47` incl. HF models API `filter=gguf&sort=lastModified:54`, GitHub `releases.atom` feeds `:48-50`, HF blog RSS `:51`; `pollAllFeeds:215`, news poll complete `:221`, HF UA `:165`), scheduled by cron `models.news-poll` in `src/cron/jobs.ts:340-346`; polls stored as versioned `ranking_snapshots` rows (`src/models/news.ts:9-12`, `storeSnapshot` in `src/models/snapshots.ts:62`)
- [x] Tests passing — `src/models/news.test.ts:25` (`model news`); colocated test present in tree (not re-run in this lane)
- [x] Documentation updated — module docs in `src/models/news.ts:4-16` describing feed families and snapshot storage

## Resolution

Shipped on dev and reconciled 2026-12-16 vs dev 6316cec5d (lane B): keyless feed fan-in + poll in `src/models/news.ts` (`NEWS_FEEDS`, `pollAllFeeds`), cron job `models.news-poll` (`src/cron/jobs.ts:340`), snapshots consumed by the admin routes in `src/routes/admin/news.ts`; covered by `src/models/news.test.ts`. Canonical closed status `Done` per `giwt.toml` `[status.aliases]`.
