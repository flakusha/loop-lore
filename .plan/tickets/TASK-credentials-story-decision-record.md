<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: credentials-story-decision-record

**Status:** Done
**Landing:** ADR landed on dev in `cf35d88fc` (docs(plan): credentials issuer model ADR); the dev skeleton was superseded by the branch's Done + ADR content at landing. Verified 2026-12-14: ADR present at `docs/plan-gen/adr/ADR-credentials-issuer-model.md`.
**Priority:** high
**Effort:** Medium
**Epic:** epic-principal-scoped-credentials

**Summary:**

Resolve epic-principal-scoped-credentials §5 Q4 (admin-issued scoped tokens vs OAuth-style) into an ADR covering both sibling scenarios at once. Key research findings (from the 2026-11-05 credential research pass): BYOK needs agent-key→subject binding; federation needs instance-issued work tokens and a peer principal; the design constraints are one issuer, one credential table, tier vocabulary = FacadeScope ("read" | "chat-write" today, extendable), and a fail-closed verification seam that is a sibling of `authenticate` + `requireAuthGuard`. Both sibling epics (`epic-agentic-integration-mcp-acp`, `epic-harness-rsi-repo-access`) declare this as their single dependency, so the decision unblocks all seven implementation tickets. Existing posture to respect: `src/integrations/harness/isolation-gate.ts:8-24` binds allowed execution to exactly one userId and never shares subscriptions; `src/middleware/types.ts:13` declares PrincipalKind with `user-worktree`/`external-agent` produced nowhere; the facade scope tier seam lives at [branch epic-agentic-integration] `src/integrations/loop-lore-facade/authz.ts:20-23` ("scope becomes an enforced key-tier check once the scoped-credential epic lands (Q4); until then every admitted principal holds both tiers").

**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Acceptance Criteria:**

- [x] ADR records the Q4 decision (token shape, issuer model, tier vocabulary) with rationale for both BYOK and federation scenarios (verified 2026-12-14: ADR present on dev).
- [x] One issuer, one credential table, FacadeScope tier vocabulary documented (verified 2026-12-14: ADR present on dev).
- [x] Verification seam design fail-closed and a sibling of `authenticate`/`requireAuthGuard` (verified 2026-12-14: ADR present on dev).

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Resolved:** 2026-11-20 registry-driven close: git issue 70801ad (registry tip: 65828760f Konstantin Fedotov Auto-closed: appended .md marker marks TASK-CREDENTIALS-STORY-DECISION-)
