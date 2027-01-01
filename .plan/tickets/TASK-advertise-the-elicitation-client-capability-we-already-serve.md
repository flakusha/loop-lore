<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Advertise the elicitation client capability we already serve

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-external-harness-acp

**Summary:** Advertise the `elicitation` client capability in the ACP `initialize` response so the already-served `elicitation/create` handler is reachable by capability-gating agents.

**Context:** `initialize` advertised only `fs` (`src/integrations/harness/generic-acp.ts:633-638`) while `elicitation/create` was served (`:731-733`); an omitted capability reads as unsupported, so a capability-gating agent never sends the request and the handler is dead on the wire. `terminal` is correctly unadvertised because there is no handler. Fixed in the `promotion-1204` worktree; `src/integrations/harness/generic-acp-capabilities.test.ts` asserts the full `clientCapabilities` object (including elicitation) and that `terminal` stays absent.

**Acceptance Criteria:**

- [x] `clientCapabilities` includes elicitation.
- [x] A gated agent's `elicitation/create` reaches `serveElicitation`.
- [x] `terminal` remains unadvertised.

**Status note (2026-12-29):** Done — capability advertised at
`src/integrations/harness/acp-session-transport.ts:113-118`
(`elicitation: { form: {} }`, handler-independent gates only), handler
dispatch at `src/integrations/harness/acp-server-requests.ts:158-159`, wire
assertions in `src/integrations/harness/generic-acp-capabilities.test.ts:61-122`
(including `terminal` absence).

**Caveats:** Stale state (an agent caches capability negotiation — old sessions keep the prior view); observability (assert the wire payload, not just the handler); no new wire surface for `terminal`.

**Resolved:** 2026-12-29 registry-driven close: git issue 0d89c78 (registry tip: c93079b34 Konstantin Fedotov Auto-closed: appended .md marker marks TASK-ADVERTISE-THE-ELICITATION-C)
