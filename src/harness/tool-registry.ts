// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * tool-registry.ts — per-tool metadata registry for the assistant tool loop.
 *
 * Extends the external-tools catalog (same module family, no second
 * convention): every entry carries
 * `{name, domain, cost, sideEffects, minRole, requiresExternalTools, discoveryOnly}`.
 * The default prompt context loads the CATALOG (names + one-line domains)
 * via `catalogLines`; the full JSON schema is only materialized through
 * `schemaFor(name)` when a caller (model selection or `discover_tools`)
 * asks for one tool. Capability tags are READ from
 * `src/assistant/capabilities.ts` policy semantics (`read-*` allow,
 * `write-*` review) — the `sideEffects` field mirrors them without
 * importing the capability table.
 *
 * Subagents inherit a SUBSET: read-only entries (`sideEffects: "none"`)
 * by default; write tools need an explicit grant (`allowWrite`).
 */
import { DISCOVER_SKILLS, discoverSkillsTool, SKILLS, skillsTool, } from "../agents/skills/tool";
import { ChatParticipantRole, } from "../db/enums-core/actors";
import { HARNESS_JOB_UPDATE, harnessJobUpdateTool, } from "../integrations/harness/job-tools";
import {
  HARNESS_RUN_LIST,
  HARNESS_RUN_LOG_TAIL,
  HARNESS_RUN_READ,
  HARNESS_RUN_TRANSCRIPT,
  harnessRunListTool,
  harnessRunLogTailTool,
  harnessRunReadTool,
  harnessRunTranscriptTool,
} from "../integrations/harness/run-history-tools";
import type { ToolDefinition, } from "../plugins/types";
import { ASK_USER, askUserTool, } from "./ask-user-tool";
import {
  AST_GREP_REWRITE,
  AST_GREP_SEARCH,
  astGrepRewriteTool,
  astGrepSearchTool,
} from "./ast-grep-tools";
import {
  CTX_CALL,
  ctxCallTool,
  RTK_RUN,
  rtkRunTool,
} from "./external-tools";
import {
  MEMORY_RECALL,
  MEMORY_REMEMBER,
  memoryRecallTool,
  memoryRememberTool,
} from "./memory-tools";
import {
  PROJECT_WORKTREES,
  PROJECTS_LIST,
  projectsListTool,
  projectWorktreesTool,
} from "./project-tools";
import { TOOL_REGISTRY, } from "./tool-registry-data";
import {
  SANDBOX_RUN,
  sandboxRunTool,
  WEB_SEARCH,
  webSearchTool,
} from "./web-tools";

/** Declared invocation cost class. */
export type ToolCost = "free" | "cheap" | "expensive";

/** Whether a call can mutate anything (`write`) or is pure read (`none`). */
export type ToolSideEffects = "none" | "write";

/** VENDOR tier under the strict-dependency policy: installed binary, never an npm dep. */
export interface VendorToolDeclaration {
  /** Fixed policy tier; no dynamic resolution. */
  readonly level: "VENDOR";
  /** Explicit executable name, resolved at spawn; no PATH-discovery fallback. */
  readonly command: string;
}

/** One registry row: the metadata contract from the ticket. */
export interface ToolRegistryEntry {
  /** Canonical tool name (matches the registered ToolDefinition). */
  name: string;
  /** One-line domain label used by the catalog. */
  domain: string;
  /** Declared invocation cost class. */
  cost: ToolCost;
  /** Whether a call mutates anything. */
  sideEffects: ToolSideEffects;
  /** Minimum chat participant role. */
  minRole: ChatParticipantRole;
  /** Whether the tool shells out to an external binary. */
  requiresExternalTools: boolean;
  /** Catalog-only entry (advertised but never auto-expanded). */
  discoveryOnly: boolean;
  /** VENDOR-tier declaration, or null for in-process tools. */
  vendor: VendorToolDeclaration | null;
}

/** Chat participant role privilege ranking (low → high). */
const ROLE_RANK: Record<ChatParticipantRole, number> = {
  guest: 0,
  observer: 1,
  member: 2,
  gm: 3,
  owner: 4,
};

/** Filter inputs shared by registry queries. */
export interface RegistryFilter {
  /** Caller's chat participant role; unknown/missing roles rank lowest. */
  role?: string | null;
  /** Task type matched against the entry domain; undefined = no filter. */
  taskType?: string;
  /** False (default) excludes entries with side effects. */
  allowWrite?: boolean;
}

/**
 * Privilege rank of a chat participant role; unknown/missing roles rank lowest.
 * @param role role name, or null/undefined for an unresolved caller
 * @returns the rank (guest = 0 … owner = 4)
 */
export function roleRank(role: string | null | undefined,): number {
  return role !== null && role !== undefined && role in ROLE_RANK
    ? ROLE_RANK[role as ChatParticipantRole]
    : ROLE_RANK.guest;
}

/**
 * The registry row describing one canonical tool name.
 * @param name canonical tool name
 * @param registry entries to resolve against (defaults to the full registry)
 * @returns the row, or undefined for a tool the registry does not describe
 */
export function registryEntryFor(
  name: string,
  registry: readonly ToolRegistryEntry[] = TOOL_REGISTRY,
): ToolRegistryEntry | undefined {
  return registry.find((entry,) => entry.name === name);
}

/**
 * Filter the registry by role, task type and write allowance.
 * @param filter see {@link RegistryFilter}
 * @returns the visible entries in registry order
 */
export function filterRegistry(
  filter: RegistryFilter = {},
  registry: readonly ToolRegistryEntry[] = TOOL_REGISTRY,
): readonly ToolRegistryEntry[] {
  const rank = roleRank(filter.role,);
  return registry.filter((entry,) =>
    ROLE_RANK[entry.minRole] <= rank &&
    (filter.taskType === undefined || entry.domain === filter.taskType) &&
    (filter.allowWrite === true || entry.sideEffects === "none")
  );
}

/**
 * Whether a caller role may use one registry entry. The entry's own `minRole`
 * gates it, and a write-capable entry additionally requires at least Member,
 * so no caller-supplied flag can widen a write entry.
 * @param entry registry row
 * @param role caller chat role; unknown/missing ranks as guest (fail closed)
 * @returns true when the entry is visible to the caller
 */
export function entryVisibleToRole(entry: ToolRegistryEntry, role: string | null | undefined,): boolean {
  const rank = roleRank(role,);
  return ROLE_RANK[entry.minRole] <= rank &&
    (entry.sideEffects === "none" || rank >= ROLE_RANK[ChatParticipantRole.Member]);
}

/**
 * Catalog lines for the prompt section: names + one-line domains only —
 * never schemas.
 * @param entries visible registry entries
 * @returns one line per entry
 */
export function catalogLines(entries: readonly ToolRegistryEntry[],): string[] {
  return entries.map((entry,) =>
    `${entry.name} — ${entry.domain} (${entry.cost}, ${
      entry.sideEffects === "none" ? "read-only" : "writes"
    }, min role ${entry.minRole})`
  );
}

/** The registered tool definitions, by canonical name. */
const TOOL_DEFINITIONS: Record<string, ToolDefinition> = {
  [RTK_RUN]: rtkRunTool,
  [CTX_CALL]: ctxCallTool,
  [WEB_SEARCH]: webSearchTool,
  [SANDBOX_RUN]: sandboxRunTool,
  [AST_GREP_SEARCH]: astGrepSearchTool,
  [AST_GREP_REWRITE]: astGrepRewriteTool,
  [SKILLS]: skillsTool,
  [DISCOVER_SKILLS]: discoverSkillsTool,
  [MEMORY_RECALL]: memoryRecallTool,
  [MEMORY_REMEMBER]: memoryRememberTool,
  [HARNESS_JOB_UPDATE]: harnessJobUpdateTool,
  [HARNESS_RUN_READ]: harnessRunReadTool,
  [HARNESS_RUN_LIST]: harnessRunListTool,
  [HARNESS_RUN_TRANSCRIPT]: harnessRunTranscriptTool,
  [HARNESS_RUN_LOG_TAIL]: harnessRunLogTailTool,
  [ASK_USER]: askUserTool,
  [PROJECTS_LIST]: projectsListTool,
  [PROJECT_WORKTREES]: projectWorktreesTool,
};

export { toolsForWorktree, } from "./worktree-tools";
/**
 * Full schema for ONE selected tool — the on-demand half of the
 * catalog-vs-schema loading rule.
 * @param name canonical tool name
 * @param registry entries the selector is resolved against (defaults to the
 *   full registry; pass a `filterRegistry` result to enforce the caller's role)
 * @returns the schema bundle, or undefined for an unknown/unregistered name
 */
export function schemaFor(
  name: string,
  registry: readonly ToolRegistryEntry[] = TOOL_REGISTRY,
  definitions: Readonly<Record<string, ToolDefinition>> = {},
): {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
} | undefined {
  if (!registry.some((entry,) => entry.name === name)) { return undefined; }
  const tool = definitions[name] ?? TOOL_DEFINITIONS[name];
  if (!tool) { return undefined; }
  return { name: tool.name, description: tool.description, parameters: tool.parameters, };
}

/**
 * The registry subset a scoped subagent inherits: read-only entries by
 * default; write tools only with an explicit grant.
 * @param allowWrite true when the subagent was explicitly granted write tools
 * @returns the inherited entries in registry order
 */
export function subagentSubset(allowWrite = false,): readonly ToolRegistryEntry[] {
  return TOOL_REGISTRY.filter((entry,) => allowWrite || entry.sideEffects === "none");
}

/** Capability names that discover repo structure before content is read. */
export const STRUCTURE_DISCOVERY: readonly string[] = [
  "ctx_tree",
  "ctx_glob",
  "ctx_callgraph",
  "ctx_graph",
  "ctx_compose",
  "ctx_session",
  "rtk_status",
  "rtk_ls",
  "rtk_tree",
];

/** Capability names that read content and must follow structure discovery. */
export const CONTENT_READS: readonly string[] = [
  "ctx_read",
  "ctx_search",
  "ctx_delta",
  "rtk_read",
  "rtk_grep",
  "rtk_rg",
];

/**
 * Per-turn memory of the capabilities already invoked, shared across the
 * tool-loop rounds so the structure-first gate spans one generation turn.
 */
export interface TurnToolState {
  /** Capability names (see {@link capabilityName}) invoked this turn. */
  used: string[];
}

/**
 * Capability name of one tool call: the ctx subcommand (`ctx_call` + `tool`),
 * the rtk subcommand (`rtk_run` + `argv[0]`) or the tool name itself.
 * @param toolName canonical tool name
 * @param args parsed tool arguments
 * @returns the capability the structure-first policy reasons about
 */
export function capabilityName(toolName: string, args: Record<string, unknown> = {},): string {
  if (toolName === CTX_CALL) {
    return typeof args.tool === "string" ? args.tool : toolName;
  }

  if (toolName === RTK_RUN) {
    const [sub,] = Array.isArray(args.argv,) ? args.argv : [];
    return typeof sub === "string" ? `rtk_${sub}` : toolName;
  }

  return toolName;
}

/**
 * Structure-first gate for a minimal-context turn: a content read runs only
 * after a structure-discovery call. The refusal is a normal tool error, so
 * the model can recover by discovering structure first.
 * @param capability capability about to run (see {@link capabilityName})
 * @param used capabilities already run this turn
 * @returns the refusal message, or undefined when the call may run
 */
export function structureFirstRefusal(capability: string, used: readonly string[],): string | undefined {
  if (!CONTENT_READS.includes(capability,)) { return undefined; }
  if (used.some((name,) => STRUCTURE_DISCOVERY.includes(name,))) { return undefined; }
  return `Structure discovery first: run ctx_tree/ctx_glob/ctx_callgraph (or rtk status/ls/tree) before ${capability}.`;
}

export { TOOL_REGISTRY, };
export { type McpDiscoveryOptions, mcpRegistryEntries, mcpToolDefinitions, } from "../integrations/mcp/client";
