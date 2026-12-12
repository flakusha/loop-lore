// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin Types — Full architectural definitions
 *
 * Reference: docs/spec/plugin-system.md
 * Covers: Plugin, PluginContext, ToolDefinition, AgentRoleDefinition,
 * RouteDefinition, UIComponent, EventHandler, Migration, PluginConfigSchema.
 * @module plugin-types
 */

import type { Kysely } from "kysely";
import type { DB } from "../../../../src/db/schema";
import type { RepoAccessPrincipal } from "../../../../src/integrations/harness/repo-access/principal-scope";
import type { ToolPolicyTag } from "./tool-policy";

// ── Core Plugin ──────────────────────────────────────────────

/** Categories of plugin provenance */
export type PluginOrigin = "core" | "community" | "local";

/** Extension points a plugin origin may register. */
export type PluginCapability =
  | "routes"
  | "tools"
  | "agentRoles"
  | "uiComponents"
  | "eventHandlers"
  | "migrations";

/** A loaded plugin instance */
export interface LoadedPlugin {
  manifest: PluginManifest;
  origin: PluginOrigin;
  directory: string;
}

/**
 * Bundle-declared requirements for the canonical character shape.
 *
 * A plugin that bundles characters (e.g. fantasy-rpg) can declare which
 * `CharacterExtensions` keys are required for any character opting into
 * its bundle. The validator in `bundles.ts` enforces presence (not
 * non-emptiness) so authors can still ship drafts.
 */
export interface BundleCharacterRequirements {
  /** Top-level keys in `CharacterExtensions` that must be present. */
  required?: string[];
  /** Minimum array length for the listed keys (e.g. inventory ≥ 1). */
  minLength?: Record<string, number>;
}

/** Plugin manifest — the exported `plugin` value */
export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  author: string;
  homepage?: string;
  license?: string;
  onLoad?(context: PluginContext): Promise<void>;
  onUnload?(): Promise<void>;
  tools?: ToolDefinition[];
  agentRoles?: AgentRoleDefinition[];
  apiRoutes?: RouteDefinition[];
  uiComponents?: UIComponentDefinition[];
  eventHandlers?: EventHandlerDefinition[];
  migrations?: MigrationDefinition[];
  configSchema?: PluginConfigSchema;
  config?: Record<string, unknown>;
  /**
   * Local-only opt-in: run tools behind the worker bridge.
   * Community tools are always isolated; core tools keep the fast path.
   */
  isolateTools?: boolean;
  /** Per-bundle character extension requirements keyed by bundle id. */
  characterRequirements?: Record<string, BundleCharacterRequirements>;
}

/** Context passed to onLoad */
export interface PluginContext {
  db: Kysely<DB>;
  config: Record<string, unknown>;
  logger: PluginLogger;
  registerTool(tool: ToolDefinition): void;
  registerAgentRole(role: AgentRoleDefinition): void;
  registerApiRoute(route: RouteDefinition): void;
  registerUiComponent(component: UIComponentDefinition): void;
  registerEventHandler(handler: EventHandlerDefinition): void;
}

// ── Extension Points ─────────────────────────────────────────

/**
 * Per-request context passed to tool handlers by the generation tool loop.
 * Optional for plugin tools; builtin tools (e.g. memory writes) use it to
 * reach the database and the generating actor/chat.
 */
export interface ToolExecutionContext {
  db: Kysely<DB>;
  actorId: string;
  chatId: string;
  /**
   * Explicit escalation for the worktree scope guard
   * (`src/harness/worktree-scope.ts`): allows tool path arguments that resolve
   * outside the worktree root. Every escalation is logged; default is deny.
   */
  requestRootChange?: boolean;
  /**
   * Aborted by `executePluginTool` when the tool timeout fires. Handlers that
   * do cancellable work should observe it; ignoring it keeps the old
   * fire-and-forget behaviour.
   */
  signal?: AbortSignal;
  /** Caller cwd/env scope for external tools; see `src/harness/tool-scope.ts`. */
  scope?: ToolScope;
  /**
   * Server-resolved principal (auth seam, never caller-supplied). When set,
   * `executePluginTool` confines path arguments to the root this principal is
   * entitled to instead of the detected worktree root.
   */
  principal?: RepoAccessPrincipal;
}

/**
 * Caller cwd/env scope for external tools. The harness guard reads it as a
 * typed field; an unscoped caller omits it.
 */
export interface ToolScope {
  /** Agent/subagent cwd for the child. */
  cwd: string;
  /** Caller's own root - the child cwd must stay inside it. */
  root: string;
  /** Scoped child env; the child receives this and nothing else. */
  env: NodeJS.ProcessEnv;
  /** Explicitly shared worktree root, when the cwd lives outside `root`. */
  sharedRoot?: string;
}

/**
 * A plugin tool handler. Core handlers run in-process; community handlers,
 * and local handlers whose manifest opts in, run behind the worker bridge
 * (`./worker-host`). `policy` is a process requirement (`./tool-policy`).
 */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
  handler: (
    params: Record<string, unknown>,
    ctx?: ToolExecutionContext,
  ) => Promise<ToolResult> | ToolResult;
  timeoutMs?: number;
  /** Process requirement; see {@link ToolPolicyTag}. Never a sandbox. */
  policy?: ToolPolicyTag;
}

/**
 *
 */
export interface ToolResult {
  content: string;
  metadata?: Record<string, unknown>;
  isError?: boolean;
  /**
   * Trusted guidance from the tool author for the model consuming this
   * result. `executePluginTool` appends it to `content` as an
   * `_instruction:` line. Never copy untrusted tool output into it.
   */
  instruction?: string;
}

/**
 *
 */
export interface AgentRoleDefinition {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  tools: string[];
  modelConfig?: Record<string, unknown>;
  memoryConfig?: Record<string, unknown>;
}

/**
 * Identity resolved by the app's auth middleware and handed to plugin route
 * handlers. Declared here (not in ./route-access) so `RouteDefinition` does
 * not have to import from a module that imports it back.
 */
export interface PluginCaller {
  /** Resolved user id, or null when the request is unauthenticated. */
  userId: string | null;
  /** Resolved role, or null when the request is unauthenticated. */
  userRole: string | null;
}

/**
 * A plugin-registered HTTP route, dispatched by `dispatchPluginRoute` from the
 * app's catch-all.
 *
 * ACCESS CONTROL IS ROUTE-LEVEL, NOT ROW-LEVEL. `requiresAuth` and
 * `permissions` only decide whether the request reaches `handler` at all. They
 * do NOT scope the data a handler reads or returns: a route guarded only by
 * `requiresAuth` will happily hand any authenticated user another user's row
 * unless the handler performs its own ownership check. Always pass `caller`
 * into the handler and scope queries by `caller.userId`.
 *
 * SOLO MODE CAVEAT. `auth.required` defaults to false, and in that mode
 * `authenticate` auto-resolves every request to a single super-user (role
 * `solo`, which holds `*`). So in solo mode `requiresAuth` never denies and
 * `permissions` never denies — the declarations below restrict nothing there.
 * See ./route-access and the boot-time warning emitted by the loader.
 */
export interface RouteDefinition {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  /**
   * Handle the request. `caller` is the resolved identity (omitted when
   * anonymous). One-argument handlers stay valid — the second parameter is
   * additive.
   */
  handler: (request: Request, caller?: PluginCaller) => Promise<Response | null>;
  description?: string;
  /** Require a resolved session. See the solo-mode caveat above. */
  requiresAuth?: boolean;
  /** Every listed permission must be granted to `caller.userRole`. */
  permissions?: string[];
}

/**
 *
 */
export interface UIComponentDefinition {
  type: "web" | "tui" | "both";
  name: string;
  location: string;
  props?: Record<string, unknown>;
}

/**
 *
 */
export interface EventHandlerDefinition {
  event: string;
  handler: (data: unknown) => Promise<void>;
  description?: string;
}

/**
 *
 */
export interface MigrationDefinition {
  version: number;
  name: string;
  up: (db: Kysely<DB>) => Promise<void>;
  down?: (db: Kysely<DB>) => Promise<void>;
}

/**
 *
 */
export interface PluginConfigSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

// ── Logger subset for plugins ────────────────────────────────

/**
 *
 */
export interface PluginLogger {
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
  debug(msg: string, meta?: Record<string, unknown>): void;
}
