<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: saved searches (per-user storage, optional chat flag)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Caveats:** authorization, stale state

**Summary:**

Persist saved searches (query + filters) per user, with an optional chat_id flag scoping a saved search to a chat; listing returns own searches (chat-flagged filtered by chat when in one). Decision settled: PLAN-index-1214g S4.5.

**Context:**

Evidence: no savedSearch/saved_search anywhere in src (grep 2026-12-14). Sources: .tmp/intercom/PLAN-index-1214g.md S6 E9, .tmp/intercom/FOLLOWUPS-intercom-1216.md deferred contracts, .tmp/intercom/FOLLOWUPS-research-1216.md S8.

**Acceptance Criteria:**

- [ ] Per-user saved-search storage with nullable chat scope flag
- [ ] List returns own searches; chat-flagged filtered by current chat
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: d51a651
