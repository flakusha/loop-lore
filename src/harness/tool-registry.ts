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
import { createSkillsTool, SKILLS, skillsTool, } from "../agents/skills/tool";
import type { McpServerEntry, } from "../config/schema";
import { ChatParticipantRole, } from "../db/enums-core/actors";
import type { ToolDefinition, } from "../plugins/types";
import { AST_GREP_BINARY, } from "./ast-grep-executor";
import {
  AST_GREP_REWRITE,
  AST_GREP_SEARCH,
  astGrepRewriteTool,
  astGrepSearchTool,
  createAstGrepRewriteTool,
  createAstGrepSearchTool,
} from "./ast-grep-tools";
import {
  createCtxCallTool,
  createRtkRunTool,
  CTX_CALL,
  ctxCallTool,
  type ExternalSpawn,
  RTK_RUN,
  rtkRunTool,
  VENDOR_COMMANDS,
} from "./external-tools";
import {
  MEMORY_RECALL,
  MEMORY_REMEMBER,
  memoryRecallTool,
  memoryRememberTool,
} from "./memory-tools";
import {
  createSandboxRunTool,
  createWebSearchTool,
  type McpToolCaller,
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

// ponytail: static VENDOR declarations only — no discovery/install; add a real dependency-tier resolver when a third vendored tool arrives.
/** The registry — one row per registered external tool. */
export const TOOL_REGISTRY: readonly ToolRegistryEntry[] = [
  {
    name: RTK_RUN,
    domain: "source-code",
    cost: "cheap",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: VENDOR_COMMANDS.rtk, },
  },
  {
    name: CTX_CALL,
    domain: "source-code",
    cost: "cheap",
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: VENDOR_COMMANDS.leanCtx, },
  },
  {
    name: WEB_SEARCH,
    domain: "web-search",
    cost: "cheap",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: SANDBOX_RUN,
    domain: "sandbox",
    cost: "cheap",
    // Fail closed: ctx_execute runs code, so it mutates sandbox state exactly
    // like ctx_call does — a scoped subagent needs an explicit write grant.
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: AST_GREP_SEARCH,
    domain: "ast-grep",
    cost: "cheap",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: AST_GREP_BINARY, },
  },
  {
    name: AST_GREP_REWRITE,
    domain: "ast-grep",
    cost: "cheap",
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: true,
    discoveryOnly: false,
    vendor: { level: "VENDOR", command: AST_GREP_BINARY, },
  },
  {
    // Native deferred catalog: list/load/read, no external binary.
    name: SKILLS,
    domain: "skills",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: MEMORY_RECALL,
    domain: "memory",
    cost: "free",
    sideEffects: "none",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
  {
    name: MEMORY_REMEMBER,
    domain: "memory",
    cost: "free",
    sideEffects: "write",
    minRole: ChatParticipantRole.Member,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
  },
];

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
  [MEMORY_RECALL]: memoryRecallTool,
  [MEMORY_REMEMBER]: memoryRememberTool,
};

/**
 * Build the opt-in tool definitions rooted at one resolved worktree.
 * @param root - server-resolved worktree root, passed as every tool's cwd
 * @param deps - optional spawn/caller seams (production uses the defaults)
 * @param filter - role/write visibility (defaults to read-only: a write tool
 *   such as ctx_call/sandbox_run needs an explicit grant, exactly like
 *   `filterRegistry`)
 * @returns the visible tool definitions in spawn order
 */
export function toolsForWorktree(
  root: string,
  deps: { spawn?: ExternalSpawn; caller?: McpToolCaller; server?: McpServerEntry } = {},
  filter: RegistryFilter = {},
): readonly ToolDefinition[] {
  const visible = new Set(filterRegistry(filter,).map((entry,) => entry.name),);
  const built: readonly (readonly [string, ToolDefinition,])[] = [
    [RTK_RUN, createRtkRunTool({ cwd: root, spawn: deps.spawn, },),],
    [CTX_CALL, createCtxCallTool({ cwd: root, spawn: deps.spawn, },),],
    [WEB_SEARCH, createWebSearchTool({ cwd: root, caller: deps.caller, server: deps.server, },),],
    [SANDBOX_RUN, createSandboxRunTool({ cwd: root, spawn: deps.spawn, },),],
    [AST_GREP_SEARCH, createAstGrepSearchTool({ cwd: root, spawn: deps.spawn, },),],
    [AST_GREP_REWRITE, createAstGrepRewriteTool({ cwd: root, spawn: deps.spawn, },),],
    [SKILLS, createSkillsTool({ root, },),],
    [MEMORY_RECALL, memoryRecallTool,],
    [MEMORY_REMEMBER, memoryRememberTool,],
  ];

  return built.filter(([name,],) => visible.has(name,)).map(([, tool,],) => tool);
}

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

export { type McpDiscoveryOptions, mcpRegistryEntries, mcpToolDefinitions, } from "../integrations/mcp/client";
