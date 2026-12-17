<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox capability golden fixture and feature key reconciliation

**Status:** In Progress
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Tags:** honkbox
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 2, P2).

Evidence / scope note: the golden real `/v1/capabilities` document parse test already landed (honkbox-fixture-tests, dev 5824f3e3 / c34e0585), so this ticket is scoped to the remaining gaps only: phantom-key reconciliation and the 403/scope admin-UI verification. Do not re-file the landed fixture test.

Problem/Evidence:

- Phantom keys `imageOps` / `tools` / `recognition` in `src/integrations/honkbox/capabilities.ts` need removal or mapping.
- Honkbox-only keys (`realtime`, `moe_cache`, `kv_quant`, `spec_decoding`, `vae_clip`, `rag`) need an explicit decide/keep decision.
- The 403/scope admin-UI distinction needs verification in the same pass; split a BUG only if verification fails.

**Context:**

The golden `/v1/capabilities` parse fixture already landed (dev 5824f3e3 / c34e0585), so this ticket covers only the remaining capability-key reconciliation and the 403/scope admin-UI verification. Keys were audited against the honkbox `capabilities.rs` source: `imageOps`/`tools`/`recognition` are real top-level sections kept as presence gates, while honkbox-only `FeatureFlags` have zero loop-lore consumers and are dropped from `HONKBOX_FEATURE_KEYS`.

**Acceptance Criteria:**

- [x] Landed golden-fixture parse test acknowledged (dev 5824f3e3 / c34e0585); no duplicate fixture filed.
- [x] Phantom keys (`imageOps`/`tools`/`recognition`) removed or mapped, with fixture coverage.
- [x] Honkbox-only keys (`realtime`, `moe_cache`, `kv_quant`, `spec_decoding`, `vae_clip`, `rag`) explicitly decided (keep/map/drop) and pinned by fixtures.
- [x] 403/scope admin-UI distinction verified; BUG split only if verification fails.

**Evidence / Resolution (worktree honkbox-feature-keys-1216, commit ed0ec5922):**

Audit against honkbox `crates/api-types/src/api/capabilities.rs` (read-only): `imageOps`/`tools`/`recognition` are NOT phantom wire keys and NOT honkbox `FeatureFlags` — they are real TOP-LEVEL `Capabilities` sections (`image_ops` :66, `tools` :78, `recognition` :83). Decision per key:KEEP all three gate keys, re-documented as top-level presence gates in `HONKBOX_FEATURE_KEYS` (capabilities.ts). Evidence: parser maps `image_ops`/`tools`/`recognition` (capabilities.ts:771-901 post-patch numbering ±); callers — `imageOps`: matting factory + honkbox matting provider (also needs `mattingAvailable`); `recognition`: admin status projection (`honkbox-status-capabilities.ts`, panel); `tools`: admin status `toolsEnabled` (honkbox-status.ts gate). No caller fix needed; no breaking change. Pinned in `capabilities.fixture.test.ts` (gate true + parsed shapes on the golden fixture).

Honkbox-only `FeatureFlags` (`realtime` :351, `moe_cache` :356, `kv_quant` :362, `spec_decoding` :369, `vae_clip` :336, `rag` :394): decision DROP — zero loop-lore consumers (grep across honkbox integration/generation/admin surfaces). Added to the golden fixture with faithful wire shapes and pinned: parser ignores them, `HONKBOX_FEATURE_KEYS` excludes them (fixture test). Revisit only when a caller needs e.g. `vae_clip` gating.

403/scope admin UI: dispatch path already distinct (`provider.ts` `mapHonkboxDispatchError` 401→`HonkboxAuthError`, 403→`HonkboxScopeError`, pinned by `provider-auth-errors.test.ts`), but the admin status PROBE path collapsed both to reason `http-error`. Fixed minimally in `honkbox-status.ts` `readStatus`: probe `httpStatus` 401→`auth-rejected`, 403→`scope-denied` (panel renders `status.reason` verbatim). No BUG split needed — fixed in this pass. Pinned by a new `honkbox-status.test.ts` case.

Verification: `bun test src/integrations/honkbox src/routes/admin/honkbox-status.test.ts src/generation/matting` → 323 pass / 0 fail; `bun run typecheck:backend` PASS; `dprint check` clean on all changed files. Commit: ed0ec5922 (`fix(honkbox): reconcile capability feature keys`). Not finalized.

git issue: eb70751
