<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Advertise the elicitation client capability we already serve

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-external-harness-acp

**Summary:** Advertise the `elicitation` client capability in the ACP `initialize` response so the already-served `elicitation/create` handler is reachable by capability-gating agents.

**Context:** `initialize` advertised only `fs` (`src/integrations/harness/generic-acp.ts:633-638`) while `elicitation/create` was served (`:731-733`); an omitted capability reads as unsupported, so a capability-gating agent never sends the request and the handler is dead on the wire. `terminal` is correctly unadvertised because there is no handler. Fixed in the `promotion-1204` worktree; `src/integrations/harness/generic-acp-capabilities.test.ts` asserts the full `clientCapabilities` object (including elicitation) and that `terminal` stays absent.

**Acceptance Criteria:**

- [ ] `clientCapabilities` includes elicitation.
- [ ] A gated agent's `elicitation/create` reaches `serveElicitation`.
- [ ] `terminal` remains unadvertised.

**Caveats:** Stale state (an agent caches capability negotiation — old sessions keep the prior view); observability (assert the wire payload, not just the handler); no new wire surface for `terminal`.
