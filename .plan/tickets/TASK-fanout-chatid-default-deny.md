<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Make fan-out content an explicit chat/blob union

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-licensing
**Related:** `src/federation/fan-out.ts`, `src/federation/clearance.ts`, `src/federation/clearance.test.ts`, `TASK-licensing-publish-enforcement-point.md`, `TASK-licensing-publish-authorization-predicate.md`
**Summary:** See ## Summary below.
**Context:** See ## Context below.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Summary

Close the optional-field gate bypass in the federation fan-out path — a
**plan-hygiene defect**, not a licensing bug. The prior marker mitigation made
chat clearance conditional on caller-supplied `chatId`, `chatDerived`, `kind`,
or `contentType`; an unmarked payload still took the ungated path. The
production message caller already supplies `kind: "chat"` and `chatId`, so the
residual defect is latent for future or untyped callers rather than a current
production exploit.

## Context

**Verified premise before this cut:**

- `FanOutContent` made `chatId`, `chatDerived`, and `kind` optional, and the
  gate inferred chat derivation from any of four markers. Unmarked content
  reached reservation and push without `authorizeChatExport`.
- `src/routes/messages/post-insert.ts:83-90` already passes explicit
  `kind: "chat"` and `chatId`; consented chat and TOCTOU behavior must remain
  unchanged.
- `src/federation/clearance.test.ts` and `src/federation/sharing.test.ts`
  contained implicit blob fixtures and chat fixtures without a kind.

**Implemented contract:**

- `FanOutContent` is a shared base plus a discriminated union:
  `{ kind: "chat"; chatId: string }` or `{ kind: "blob"; chatId?: never }`.
- `chatDerived` and all marker inference are removed. Only exact
  `kind === "blob"` takes the ungated path; the pre-reservation gate and
  pre-push re-check run for `kind === "chat"`.
- Runtime guards reject missing/invalid discriminators, malformed chat
  payloads without a non-empty string `chatId`, and blobs carrying
  `contentType: "chat"`, any defined `chatId`, or `chatDerived: true` before
  reservation, push, or retry queuing.
- Outbox retry metadata receives `chatId` only for chat content.

**Why it is filed here.** `TASK-licensing-publish-enforcement-point.md` names
this code as the shape to copy for the publish gate's structurally
unavoidable verdict. The explicit union is the counterexample to copying an
optional-field check into a security boundary.

**Nothing in this ticket changes licensing behavior.** It is tracked so the
defect is fixed deliberately next to the work that depends on its absence,
rather than discovered later.

## Acceptance Criteria

- [x] Chat content requires `chatId`; non-chat content requires explicit
      `kind: "blob"` — the optional marker skip is gone
- [x] The invariant is enforced by the discriminated union and runtime
      discriminator/malformed-chat denial, not by a doc comment
- [x] The former implicit no-chatId test is rewritten as an explicit blob path,
      with malformed-chat, missing-kind, and contradictory blob-marker tests
      proving no reserve, push, or retry
- [x] Consented chat pushes are behaviorally unchanged
- [x] Existing non-chat fixtures use the explicit, tested blob path

**Resolved:** 2026-11-30 registry-driven close: git issue b990548 (registry tip: bf7cc0459 Konstantin Fedotov Close issue)
