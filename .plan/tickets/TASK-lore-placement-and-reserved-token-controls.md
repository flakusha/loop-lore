<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Lore placement and reserved token controls

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-lore-knowledge

**Summary:** Add tokenBudget/reservedTokens/insertionPosition to lore rows + assembler; reserved tokens survive pruning.
**Context:** XG-21 (2026-12-13 duplicate check); start from shipped cap.
**Acceptance Criteria:** Three lore fields, deterministic placement, no phrase-bias/logprobs.

## Summary

Add `tokenBudget`/`reservedTokens`/`insertionPosition` to lore rows and the assembler: reserved tokens survive pruning and placement is deterministic. Skip phrase-bias/logprobs. Start from the shipped cap. This is XG-21 from the 2026-12-13 duplicate check.

## Context

Under epic-lore-knowledge (or epic-chat-context-optimization). The cap/prune order already ships; this ticket extends it rather than diagnosing a missing cap.

## Acceptance Criteria

- [ ] `tokenBudget`, `reservedTokens`, `insertionPosition` added to lore rows.
- [ ] Assembler honours the three fields; reserved tokens survive pruning.
- [ ] Placement is deterministic.
- [ ] Phrase-bias/logprobs are explicitly out of scope.

## Cross-links

- none (start from shipped cap)

## Open Questions

**Caveats:** none (start from shipped cap). Hazards: budget is a request-boundary guard; assembly is pure/deterministic; no lock lifecycle; idempotent pruning; observable via assembled-token tests.

