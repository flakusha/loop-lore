// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tool gating — gate plugin tools by agent role.
 *
 * Extracted from tool-execution.ts to keep that module under the size budget.
 */

import { AST_GREP_REWRITE, AST_GREP_SEARCH, } from "../../harness/ast-grep-tools";
import { CTX_CALL, externalToolsEnabled, RTK_RUN, } from "../../harness/external-tools";
import { SANDBOX_RUN, WEB_SEARCH, } from "../../harness/web-tools";
import { getLogger, } from "../../logger";
import { registry, } from "../../plugins/registry";
import type { ToolDefinition, } from "../../plugins/types";

/** Tools that require explicit role assignment even when globally enabled. */
const EXTERNAL_TOOL_NAMES: ReadonlySet<string> = new Set([
  RTK_RUN,
  CTX_CALL,
  WEB_SEARCH,
  SANDBOX_RUN,
  AST_GREP_SEARCH,
  AST_GREP_REWRITE,
],);

/**
 * Gate plugin tools by the actor's assigned agent role.
 *
 * UNASSIGNED (`null`) keeps the ordinary registered tools: `agent_role` is a per-character
 * plugin persona (`actors.agent_role`), not an authz principal. The INVARIANT that
 * makes this safe is upstream, not here: `validateGenerateRequest`
 * (`./validate.ts`) rejects any `actorId` that is not a participant of the very
 * chat being generated, so the `actors` lookup in the sole caller
 * (`./provider-request.ts:56`) can only MISS for a character that genuinely has
 * no plugin persona — the benign case. If that check is ever relaxed, a missing
 * or failed lookup returns `null` again and this branch becomes an authz bypass.
 * The opt-in external tools are the exception: an unassigned persona never
 * inherits rtk/lean-ctx just because the operator enabled them globally; an
 * explicit role that lists them still receives them.
 * An ASSIGNED role that does not resolve DENIES instead — a typo or a disabled
 * plugin's role must never widen the surface (BUG-plugin-tool-authorization-fails-open).
 * @param agentRole - The actor's assigned plugin agent role id (or null)
 * @returns The filtered list of plugin tool definitions
 */
export function gatePluginToolsByRole(agentRole: string | null,): ToolDefinition[] {
  const pluginTools = registry.getAllTools();
  if (!agentRole) {
    // External tools are privileged: an unassigned persona keeps the ordinary
    // tool surface but never inherits rtk/lean-ctx from the global opt-in flag.
    if (!externalToolsEnabled()) { return pluginTools; }
    return pluginTools.filter((tool,) => !EXTERNAL_TOOL_NAMES.has(tool.name,));
  }

  const role = registry.getAgentRole(agentRole,);
  // Fail CLOSED — an unresolvable id must never yield MORE tools than a resolvable one.
  if (!role) {
    auditUnresolvedRole(agentRole,);
    return [];
  }

  if (!role.tools?.length) { return []; }

  const allowed: Record<string, true> = {};
  for (const name of role.tools) { allowed[name] = true; }
  const out: ToolDefinition[] = [];
  for (const t of pluginTools) { if (allowed[t.name]) { out.push(t,); } }
  return out;
}

/**
 * Log a denial from an agent role id no plugin registers (best-effort, like `auditDenial` in src/plugins/route-access.ts).
 * @param agentRole - The assigned role id that failed to resolve
 */
function auditUnresolvedRole(agentRole: string,): void {
  try {
    getLogger().warn("plugin tool gate denied: unresolvable agent role", {
      module: "authz",
      agentRole,
      registeredRoles: registry.getAllAgentRoles().map((r,) => r.id),
    },);
  } catch {
    // Logger not initialised — swallow.
  }
}
