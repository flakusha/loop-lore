<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Rerank via honkbox when capability enabled

**Status:** In Progress
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-rag-retrieval
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Scope: memory rerank scorer swaps when isHonkboxFeatureEnabled rerank; local ordering contract unchanged. AC: feature off keeps local scorer byte-identical. No server dep; capability already parsed.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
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
- [x] Exactly one bearer is sent with an explicit key; a shared key is never
      sent to loopback.
- [x] Feature off keeps the local scorer byte-identical (existing AC above).
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M18.

## 2026-12-19 implementation (M18)

- Bearer fix: `rerankViaLlamaCpp` resolves the explicit key regardless of
  provider label via the loopback-safe resolver
  (`resolveRerankApiKey`, shared-key loopback rule); exactly one bearer
  is sent with an explicit key, shared key never to loopback.
- Capability gate/swap: `embeddings.ts` swaps to the honkbox rerank
  endpoint only when the cached probe proves `rerank`
  (`honkboxRerankTarget`); feature off keeps the local scorer
  byte-identical.
- Verification: `rerank.test.ts`, `embeddings.test.ts` in the 607-pass
  combined sweep; `typecheck:backend` exit 0.
