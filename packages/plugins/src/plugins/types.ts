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

import type { Kysely, } from "kysely";
import type { ContentProvenance, } from "../../../../src/characters/spec/character";
import type { DB, } from "../../../../src/db/schema";
import type { RepoAccessPrincipal, } from "../../../../src/integrations/harness/repo-access/principal-scope";
import type { SandboxCapabilities, } from "./sandbox-rpc";
import type { ToolPolicyTag, } from "./tool-policy";

export type { ContentProvenance, } from "../../../../src/characters/spec/character";

// ── Core Plugin ──────────────────────────────────────────────

/** Categories of plugin provenance */
export type PluginOrigin = "core" | "community" | "local";

/** Trust tier for a loaded plugin. */
export type PluginTrustTier = "core" | "catalog-signed" | "local-unsigned";

/** Provenance metadata for a plugin artifact. */
export interface PluginProvenance {
  readonly publisher?: string;
  readonly sourceKind?: "local" | "catalog" | "core";
  readonly artifactHash?: string; // sha256 hex
  readonly signature?: string; // base64
  readonly signatureStatus?: "valid" | "invalid" | "missing" | "untrusted";
}

/** Extension points a plugin origin may register. */
export const PLUGIN_CAPABILITIES = [
  "routes",
  "tools",
  "agentRoles",
  "uiComponents",
  "eventHandlers",
  "migrations",
  "promptInterceptors",
] as const;
export type PluginCapability = typeof PLUGIN_CAPABILITIES[number];

/** Write-authority ladder, weakest to strongest. */
export const WRITE_AUTHORITIES = ["read", "create-update", "delete",] as const;
export type WriteAuthority = typeof WRITE_AUTHORITIES[number];

/**
 * Coarse tool groups, each naming an existing extension point. Deliberately
 * has no signature field: origin policy, not a claimed signature, decides
 * what a tool may do.
 */
export const TOOL_GROUPS = {
  read: "tools",
  write: "tools",
  routes: "routes",
  agents: "agentRoles",
  ui: "uiComponents",
  events: "eventHandlers",
  migrations: "migrations",
} as const satisfies Record<string, PluginCapability>;
export type ToolGroup = keyof typeof TOOL_GROUPS;

/** A loaded plugin instance */
export interface LoadedPlugin {
  manifest: PluginManifest;
  origin: PluginOrigin;
  directory: string;
  provenance?: PluginProvenance;
  trustTier?: PluginTrustTier;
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

/** Static sandbox declarations for community plugin tools. */
export interface SandboxDeclarations {
  readonly tools?: readonly string[];
}

/** Plugin manifest — the exported `plugin` value */
export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  author: string;
  homepage?: string;
  license?: string;
  onLoad?(context: PluginContext,): Promise<void>;
  onUnload?(): Promise<void>;
  tools?: ToolDefinition[];
  agentRoles?: AgentRoleDefinition[];
  apiRoutes?: RouteDefinition[];
  uiComponents?: UIComponentDefinition[];
  eventHandlers?: EventHandlerDefinition[];
  promptInterceptors?: PromptInterceptorDefinition[];
  migrations?: MigrationDefinition[];
  configSchema?: PluginConfigSchema;
  config?: Record<string, unknown>;
  /** Declared extension-point entry modules (paths relative to the plugin dir). */
  entrypoints?: PluginEntrypoint[];
  /** Where this copy was installed from; attached by the installer. */
  installSource?: InstallSourceRecord;
  /** Latest available version notice; attached by the update check. */
  updateNotice?: UpdateNoticeRecord;
  /**
   * Local-only opt-in: run tools behind the worker bridge.
   * Community tools are always isolated; core tools keep the fast path.
   */
  isolateTools?: boolean;
  /** Static sandbox declarations (allowed tool ids). */
  sandbox?: SandboxDeclarations;
  /** Provenance metadata for the artifact. */
  provenance?: PluginProvenance;
  /** Per-bundle character extension requirements keyed by bundle id. */
  characterRequirements?: Record<string, BundleCharacterRequirements>;
}

/** A marketplace listing. Provenance is self-reported by the publisher. */
export interface MarketplaceEntry {
  name: string;
  version: string;
  description: string;
  contentProvenance: ContentProvenance;
}

/** A declared extension-point entry module within the plugin directory. */
export interface PluginEntrypoint {
  capability: PluginCapability;
  path: string;
}

/** Where a plugin copy came from; attached by the installer, not the author. */
export interface InstallSourceRecord {
  origin: PluginOrigin;
  source: string;
  installedAt?: string;
}

/** Latest-version notice attached by the update check. */
export interface UpdateNoticeRecord {
  version: string;
  notes?: string;
  checkedAt?: string;
}

/** Context passed to onLoad */
export interface PluginContext {
  db: Kysely<DB>;
  config: Record<string, unknown>;
  logger: PluginLogger;
  registerTool(tool: ToolDefinition,): void;
  registerAgentRole(role: AgentRoleDefinition,): void;
  registerApiRoute(route: RouteDefinition,): void;
  registerUiComponent(component: UIComponentDefinition,): void;
  registerEventHandler(handler: EventHandlerDefinition,): void;
  registerPromptInterceptor(interceptor: PromptInterceptorDefinition,): void;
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
   * Chat role of the tool caller. The generation loop sets "assistant";
   * mutating tools may treat absent as "assistant" (safe default) and skip
   * their preview/confirm gate for a trusted "user" caller.
   */
  callerRole?: "assistant" | "user";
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
  /**
   * Narrow host capabilities for sandboxed subprocess tools (P2.2).
   * Only set by the sandbox runner; absent on normal in-process calls.
   * No db/fs/env/secrets/network.
   */
  capabilities?: SandboxCapabilities;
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
  handler: (params: Record<string, unknown>, ctx?: ToolExecutionContext,) => Promise<ToolResult> | ToolResult;
  timeoutMs?: number;
  /** Process requirement; see {@link ToolPolicyTag}. Never a sandbox. */
  policy?: ToolPolicyTag;
  /** Coarse tool group; inherits the origin policy of its mapped capability. */
  group?: ToolGroup;
  /** Strongest write operation this tool performs. Defaults to read. */
  writeAuthority?: WriteAuthority;
  /** Required when `writeAuthority` is delete. */
  destructive?: DestructiveToolSpec;
}

/** Contract a destructive tool must declare before the invocation check admits it. */
export interface DestructiveToolSpec {
  /** Change-log entry describing the mutation. */
  changeLog: string;
  /** Preview a call; the handler runs only when `confirmed` is true. */
  dryRun: (params: Record<string, unknown>,) => Promise<{ confirmed: boolean }>;
  /** Reverse one applied call, keyed by the receipt returned to the caller. */
  undo: (receipt: string,) => Promise<void>;
}

/** */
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
 * Voice of an agent role: how it sounds, as opposed to the expertise carried
 * by `description`/`scenario`. Mirrors the SillyTavern V2 character-card split
 * (`personality`/`mes_example`/`post_history_instructions`), reimplemented for
 * plugin roles.
 */
export interface AgentRoleVoice {
  /** Manner and disposition (the card's `personality`). */
  personality?: string;
  /** Few-shot dialogue demonstrating the voice (the card's `mes_example`). */
  mesExample?: string;
  /** Instructions appended after the conversation (the card's `post_history_instructions`). */
  postHistoryInstructions?: string;
}

/**
 * A plugin-declared agent role. Expertise and voice are separate fields so a
 * role can be reused with a different voice without rewriting what it knows.
 */
export interface AgentRoleDefinition {
  id: string;
  name: string;
  /** Expertise: what the role knows and can do. */
  description: string;
  /** Expertise: the situation the role is deployed in. */
  scenario?: string;
  systemPrompt: string;
  tools: string[];
  /** Voice: how the role sounds. Kept separate from expertise. */
  voice?: AgentRoleVoice;
  /** Few-shot examples and alternate greetings, injected as scoped messages. */
  examples?: string[];
  /** Lorebook entry ids the role draws on (scoped injection, never whole-doc dumps). */
  lorebook?: string[];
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
  handler: (request: Request, caller?: PluginCaller,) => Promise<Response | null>;
  description?: string;
  /** Require a resolved session. See the solo-mode caveat above. */
  requiresAuth?: boolean;
  /** Every listed permission must be granted to `caller.userRole`. */
  permissions?: string[];
  /** Strongest write operation this route performs. Defaults to read. */
  writeAuthority?: WriteAuthority;
}

/** */
export interface UIComponentDefinition {
  type: "web" | "tui" | "both";
  name: string;
  location: string;
  props?: Record<string, unknown>;
}

/** Hook phase: `pre` may veto; `post` is notify-only (the default). */
export type HookPhase = "pre" | "post";

/** Narrow a hook handler to matching tool calls; absent matches all. */
export interface HookMatcher {
  /** Exact tool name, or `"*"` to match every tool. */
  tool?: string;
  /** Regex tested against the tool name, or `"*"` to match every tool. */
  toolPattern?: string;
}

/**
 * Result returned by a plugin event handler. Pre-phase handlers may veto;
 * post-phase handlers notify only. `updatedInput`/`updatedOutput` are
 * reserved contract fields: v1 dispatchers do not act on them yet.
 */
export interface HookResult {
  /** Pre phase only: veto the pending action. */
  veto?: boolean;
  /** Human-readable reason attached to a veto or notification. */
  reason?: string;
  /** Extra context for post-phase notifications. */
  additionalContext?: string;
  /** Reserved for pre `tool.call` input rewrites (not v1). */
  updatedInput?: Record<string, unknown>;
  /** Reserved for post tool-result rewrites (not v1). */
  updatedOutput?: { content: string };
}

/** */
export interface EventHandlerDefinition {
  event: string;
  /** Optional tool matcher; absent matches every event payload. */
  matcher?: HookMatcher;
  /** Hook phase; defaults to `"post"` (notify-only, pre-widen behavior). */
  phase?: HookPhase;
  handler: (data: unknown,) => HookResult | void | Promise<HookResult | void>;
  description?: string;
}

/** Text a prompt interceptor appends to the assembled prompt. */
export type PromptContribution = string | { role: "system" | "user"; content: string };

/**
 * Read-only view of the turn an interceptor runs for. `readOnly` assemblies
 * (budget advisor / debug stats) never invoke interceptors; the flag is carried
 * for completeness. `parentMessageId` is null when the turn has no parent
 * (initial greeting, template preview).
 */
export interface PromptInterceptContext {
  db: Kysely<DB>;
  actorId: string;
  chatId: string;
  worldId: string | null;
  userId?: string;
  task?: string | null;
  parentMessageId?: string | null;
  readOnly: boolean;
}

/**
 * A plugin prompt interceptor: returns text appended to the prompt as its own
 * section, in registration order. Append-only by contract - an interceptor
 * never sees or rewrites the assembled messages.
 */
export interface PromptInterceptorDefinition {
  /** Unique per plugin; used in logs and the debug report. */
  name: string;
  handler: (ctx: PromptInterceptContext,) => Promise<PromptContribution[] | PromptContribution | null>;
}

/** */
export interface MigrationDefinition {
  version: number;
  name: string;
  up: (db: Kysely<DB>,) => Promise<void>;
  down?: (db: Kysely<DB>,) => Promise<void>;
}

/** */
export interface PluginConfigSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

/** One field of the form generated from a PluginConfigSchema. */
export interface ConfigField {
  key: string;
  type: string;
  required: boolean;
  /** Secret fields accept writes but never echo a stored value. */
  writeOnly: boolean;
  /** A manifest config default exists for this key (the value itself is never exposed). */
  hasDefault: boolean;
}

// ── Logger subset for plugins ────────────────────────────────

/** */
export interface PluginLogger {
  info(msg: string, meta?: Record<string, unknown>,): void;
  warn(msg: string, meta?: Record<string, unknown>,): void;
  error(msg: string, meta?: Record<string, unknown>,): void;
  debug(msg: string, meta?: Record<string, unknown>,): void;
}
