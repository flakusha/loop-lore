// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tool gating — gate plugin tools by agent role.
 *
 * Extracted from tool-execution.ts to keep that module under the size budget.
 */

import { ChatParticipantRole, } from "../../db/enums-core/actors";
import { externalToolsEnabled, } from "../../harness/external-tools";
import {
  mcpRegistryEntries,
  registryEntryFor,
  roleRank,
  TOOL_REGISTRY,
  type ToolRegistryEntry,
} from "../../harness/tool-registry";
import { getLogger, } from "../../logger";
import { registry, } from "../../plugins/registry";
import type { ToolDefinition, } from "../../plugins/types";

/**
 * Gate plugin tools by the actor's assigned agent role AND the registry metadata.
 *
 * UNASSIGNED (`null`) keeps the ordinary registered tools: `agent_role` is a per-character
 * plugin persona (`actors.agent_role`), not an authz principal. The INVARIANT that
 * makes this safe is upstream, not here: `validateGenerateRequest`
 * (`./validate.ts`) rejects any `actorId` that is not a participant of the very
 * chat being generated, so the `actors` lookup in the sole caller
 * (`./provider-request.ts`) can only MISS for a character that genuinely has
 * no plugin persona — the benign case. If that check is ever relaxed, a missing
 * or failed lookup returns `null` again and this branch becomes an authz bypass.
 * Registry-described tools are the exception, decided by metadata and NOT by a
 * hardcoded name list: an unassigned persona never receives a row that is
 * `requiresExternalTools`, `sideEffects: write`, or ranked above guest.
 * An ASSIGNED role that does not resolve DENIES instead — a typo or a disabled
 * plugin's role must never widen the surface (BUG-plugin-tool-authorization-fails-open).
 * An assigned role that NAMES a tool still loses it when the row's `minRole`
 * outranks the actor's chat participant role, or when the row requires external
 * tools and the operator flag is off.
 * @param agentRole - The actor's assigned plugin agent role id (or null)
 * @param participantRole - The actor's `chat_participants.role_in_chat` (or null)
 * @param rows - registry rows to authorize against (defaults to the shipped registry)
 * @param mcpRows - discoverable MCP rows (defaults to the configured bridge catalog)
 * @returns The filtered list of plugin tool definitions
 */
export function gatePluginToolsByRole(
  agentRole: string | null,
  participantRole: string | null = null,
  rows: readonly ToolRegistryEntry[] = TOOL_REGISTRY,
  mcpRows: readonly ToolRegistryEntry[] = mcpRegistryEntries(),
): ToolDefinition[] {
  const pluginTools = registry.getAllTools();
  const auth: GateAuthorization = {
    assigned: Boolean(agentRole,),
    participantRole,
    externalTools: externalToolsEnabled(),
    // Static rows first: an authored row always wins over a discovered one.
    rows: [...rows, ...mcpRows,],
  };

  if (!agentRole) {
    return pluginTools.filter((tool,) => authorized(tool.name, auth,));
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
  for (const t of pluginTools) {
    if (allowed[t.name] && authorized(t.name, auth,)) { out.push(t,); }
  }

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

/** What one caller must be authorized against in the tool registry. */
interface GateAuthorization {
  /** False when the actor has no plugin persona (unassigned). */
  assigned: boolean;
  /** Chat participant role of the generating actor; unknown ranks lowest. */
  participantRole: string | null;
  /** Whether the operator opted into external tools. */
  externalTools: boolean;
  /** Rows to authorize against (tests inject synthetic rows). */
  rows: readonly ToolRegistryEntry[];
}

/**
 * Whether the registry metadata authorizes one tool for this caller.
 *
 * Tools the registry does not describe (ordinary plugin tools) keep the
 * pre-existing behaviour: the role allowlist decides.
 * @param name - canonical tool name
 * @param auth - see {@link GateAuthorization}
 * @returns true when the tool may be advertised to this caller
 */
function authorized(name: string, auth: GateAuthorization,): boolean {
  const entry = registryEntryFor(name, auth.rows,);
  if (!entry) { return true; }
  // An unassigned persona never inherits an external tool; an assigned one
  // needs the operator flag on top of naming it in `role.tools`.
  if (entry.requiresExternalTools && (!auth.assigned || !auth.externalTools)) { return false; }
  // No write tool reaches a caller without an explicit role grant.
  if (!auth.assigned && entry.sideEffects === "write") { return false; }
  const callerRank = roleRank(auth.assigned ? auth.participantRole : ChatParticipantRole.Guest,);
  return roleRank(entry.minRole,) <= callerRank;
}
