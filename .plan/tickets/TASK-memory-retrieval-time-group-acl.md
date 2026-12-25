<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Memory retrieval time group acl

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:** Recall/embedding-time ACL keyed on group-chat membership, reuse shareability fields, default-deny, leak tests.
**Context:** XG-35 (2026-12-13 duplicate check); cross-link epic-memory-isolation-design.
**Acceptance Criteria:** Recall + embedding ACL, shareability reuse, default-deny, leak/no-leak tests.

## Summary

Add recall/embedding-time ACL keyed on group-chat actor membership, reusing shareability fields, default-deny, with leak/no-leak tests; cross-check open cross-user IDOR BUGs first. This is XG-35 from the 2026-12-13 duplicate check.

## Context

Under epic-memory-knowledge-systems (cross-link epic-memory-isolation-design). No decision gate recorded.

## Acceptance Criteria

- [ ] Recall-time ACL keyed on group-chat actor membership.
- [ ] Embedding-time ACL with the same rule.
- [ ] Existing shareability fields reused.
- [ ] Default-deny, with leak/no-leak tests.
- [ ] Open cross-user IDOR BUGs cross-checked first.

## Cross-links

- cross-link epic-memory-isolation-design; cross-check open cross-user IDOR BUGs first

## Open Questions

**Caveats:** none — no decision gate recorded (XG-35 gate = none). Hazards: ACL is an authorization boundary (default deny); embedding-time filtering must not leak via recall; no lock lifecycle; idempotent reads; observable via leak/no-leak tests.

