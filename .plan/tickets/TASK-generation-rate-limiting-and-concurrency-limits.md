<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Generation rate limiting and concurrency limits

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** High
**Effort:** Large
**Type:** Task
**Tags:** generation, rate-limit, concurrency, semaphore, flow-control
**Epic:** epic-generation-flow-control
**Related:** TASK-admin-generation-controls-runtime-surface.md

## Summary

No regulation on generation routes: middleware/rate-limit.ts sliding window used only by auth; concurrency unbounded (only per-chat idempotency). Add: (1) concurrency semaphore over the cancellation-tracker registry with per-user/per-chat/global tiers, configurable via generation.limits in config schema + env-map entries; (2) request-rate limits reusing createRateLimiter keyed per-user with per-IP fallback, 429 + Retry-After headers (reuse rateLimitHeaders); (3) reject-fast default with structured error body, optional queue-hold mode per scope as config policy. Provider-side backoff/circuit-breaker stays untouched. Epic: epic-generation-flow-control

## Acceptance Criteria

+- [ ] Concurrency semaphore over the cancellation-tracker registry with per-user / per-chat / global tiers
+- [ ] Request-rate limits reusing createRateLimiter keyed per-user (per-IP fallback), 429 + Retry-After via existing rateLimitHeaders
+- [ ] Config surface: generation.limits in src/config/schema/generation.ts + env-map entries; no new ad-hoc env vars
+- [ ] Reject-fast default with structured error body; optional queue-hold mode per scope as config policy
+- [ ] Provider backoff/circuit-breaker behavior unchanged (no double-throttling)
+- [ ] Tests: concurrency cap enforced across scopes; rate limit returns 429 + headers; config defaults documented

---

## Resolution (2026-11-27, verified in worktree)

All 6 AC boxes met: tiered concurrency semaphore (per-user/per-chat/global) over the cancellation-tracker registry; request-rate limits reusing createRateLimiter keyed per-user with per-IP fallback (429 + Retry-After via rateLimitHeaders); generation.limits config surface + env-map entries with no ad-hoc env vars; reject-fast default with structured error body and optional per-scope queue-hold; provider backoff/circuit-breaker unchanged; tests covering caps across scopes, 429 + headers, and documented config defaults.

New suite src/generation/generation-limits.test.ts (22 tests). Route + limits suites 153/153; merged post-rebase run 234/234 including cascade tests. dprint, eslint, typecheck, and schemas:check all clean. Commit 6bab48044 rebased onto dev 1dc61365.
