<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s8-tools-inventory: OpenWebUI tools/functions inventory (no auto-import)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, tools, security, p2
**Summary:** Detect and report OpenWebUI `tool`/`function`/`skill` records as inert inventory/manifests for manual review; never execute or register imported code.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S8). Depends on S0 reader/redaction. OpenWebUI tools/functions are Python runtime-specific; loop-lore plugins are trusted in-process TS (`src/plugins/types.ts` exposes DB/route registration). Auto-import is an RCE/supply-chain risk.

**Scope:**

- Produce redacted inventory report (name, type, description, version ids, timestamps) for `tool`, `tool_history`, `function`, `function_history`, `skill*`, and relevant config key names.
- Code bodies omitted by default or stored only as quarantined text artifact behind explicit operator action.
- No plugin loader/registry changes.

**Non-goals:** No code execution, no plugin registration, no conversion to loop-lore `ToolDefinition`, no valves/secret copy.

**Acceptance Criteria:**

- [ ] Non-empty tool/function DBs produce an inventory report; this install (empty) reports zero importable items.
- [ ] No imported executable is registered in loop-lore plugin/tool registries.
- [ ] Any exported code artifact is marked untrusted and excluded from runtime paths.
- [ ] `valves` secrets and secret-bearing config values are never emitted.

**Sub-tasks (plan breakdown):**

git issue: 8d0674d


- [ ] S8.1 `TASK-openwebui-tool-function-inventory` - redacted inventory report.

**Risks / security notes:** RCE/supply chain if executed; secret leakage in valves/config.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S8)
- `src/plugins/types.ts`
- `src/integrations/`
