<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: API-level embedding for MCP adapter (verify-first probe)

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Caveats:** stale state, verification owed

**Summary:**

Verify-first ticket: confirm whether the MCP adapter can already expose embedding capability. Only if MCP cannot expose it, build an API-level embedding path for the adapter; if MCP can expose it, record that and close without new API surface. Do not build before the confirmation lands here.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (API-level embedding for MCP adapter, only if MCP cannot expose; confirm first) citing FOLLOWUPS-intercom-1216.md and PLAN-extend #14. Existing MCP-level backend seam and prior decision notes reject a second runtime/bridge unless MCP cannot expose a needed capability (see TASK-harness-ast-layer-consumption-research in the same directory).

**Acceptance Criteria:**

- [ ] Confirmation recorded in this ticket: whether the MCP adapter can expose embedding today, with file/line evidence from the adapter surface
- [ ] If MCP can expose embedding: no API-level embedding built; ticket closed with the confirmation as evidence
- [ ] If MCP cannot expose embedding: API-level embedding exposed through the adapter, gated on this confirmation
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 7fdc8e8
