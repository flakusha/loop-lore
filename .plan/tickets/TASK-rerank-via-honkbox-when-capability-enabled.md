<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Rerank via honkbox when capability enabled

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-rag-retrieval
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Scope: memory rerank scorer swaps when isHonkboxFeatureEnabled rerank; local ordering contract unchanged. AC: feature off keeps local scorer byte-identical. No server dep; capability already parsed.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## 2026-12-03 verification note

- Honkbox TEI `score` parsing is landed at `src/memory/rerank.ts:14-16,150,181-193` with coverage at `src/memory/rerank.test.ts:161-198`, but no `isHonkboxFeatureEnabled` gate exists in `src/memory`; the capability-triggered scorer swap and the "feature off keeps local scorer byte-identical" AC remain unimplemented, so Status stays Not Started.

## 2026-12-18 honkbox gaps audit (M18)

- Bearer is never sent to honkbox today:
  `apiKey = provider === "openrouter" ? … : undefined`
  (`src/memory/rerank.ts:147`), bypassing the existing loopback safeguard for
  a shared key (`background-transport.ts:60-68`).
- Scope: resolve the explicit key regardless of provider label (loopback rule
  applies only to the shared BYOK key); swap to honkbox only when
  `isHonkboxFeatureEnabled(.., "rerank")`.
- [ ] Exactly one bearer is sent with an explicit key; a shared key is never
      sent to loopback.
- [ ] Feature off keeps the local scorer byte-identical (existing AC above).
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M18.
