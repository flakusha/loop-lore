<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: votePoll delete-then-insert runs outside a transaction (double vote)

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, data races, parallelism, partial failure

**Summary:**

votePoll deletes the prior vote row then inserts the new one outside a transaction, so concurrent votes in a single-choice poll can both land (or a crash between legs loses the vote). Poll closes_at enforcement already shipped; this is the write atomicity leg only.

**Context:**

Evidence: src/chat/service/polls.ts votePoll delete+insert without transaction (gap-review G-05). The unique index on (poll_id, user_id, option_idx) does not stop two different options racing. Sources: .tmp/research/gap-review-1213g.md G-05, .tmp/intercom/FOLLOWUPS-research-1216.md S4.

**Acceptance Criteria:**

- [ ] Delete+insert inside one transaction (or atomic upsert)
- [ ] Concurrent single-choice votes test: exactly one vote row per user
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 6d01724
