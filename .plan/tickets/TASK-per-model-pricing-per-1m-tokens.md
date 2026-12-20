<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Per-model pricing per 1M tokens

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history

**Summary:**

Operator decision 2026-12-20 (per-model pricing, OPTION C): derive where available; $/1M (per 1M tokens) for input/output/cache-write/cache-read etc. depending on what's available; admin can fill missing info APIs don't provide; missing info is NOT a blocker.

Today: `ModelLimits` (`packages/core/src/config/schema/providers.ts:11-16`) carries only `contextLimit`/`maxOutput`; instance-level `costPer1kTokens` exists but is instance-declared, not per-model. Per-model failover candidates explicitly override cost/latency to `undefined` (unknown-neutral; router sorts unknown last, never excludes) — `FIXED-autorouting-item6-priors` Item 2.

## Scope

- Derive per-model $/1M pricing (input, output, cache-write, cache-read, … only where available; no fabricated components) from provider pricing APIs / ACP-collected pricing (see TASK-autorouting-provider-usage-quota-discovery).
- Admin fill path: per-model $/1M fields in config schema (`ModelLimits`) + admin form plumbing, mirroring `authMode`/`generationProvider`.
- Missing info stays undefined/neutral and is NOT a blocker (existing router semantics).

## Acceptance Criteria

- [ ] Per-model $/1M component fields in schema with validation; admin can set them
- [ ] Derived values populate candidates where a source provides them; absent stays undefined
- [ ] Router ordering uses derived/admin pricing when present, unchanged when absent
- [ ] Tests: schema accept/reject, candidate mapping, ordering with/without pricing

**Caveats:** stale state, partial failure, observability

**Dependencies:** TASK-autorouting-provider-usage-quota-discovery (derivation source); TASK-autorouting-media-history-failover-and-selector-split (per-model candidates); .tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md §4

