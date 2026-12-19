// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 305
// Raised from default 250: principal-scope threading (scope+principal on the
// --worktree command path) grew this cohesive command file this branch.

/**
 * /rtk and /ctx — chat commands for the opt-in rtk/lean-ctx tools.
 *
 * Both commands reuse the ToolDefinitions registered for the model tool loop,
 * so argv, allowlists, path scope, env scrubbing and timeouts cannot drift.
 * Output comes back as a system message: dispatchCommand inserts it into the
 * chat row set, which is what the web assistant and TUI both render.
 */
import type { McpConfig, } from "../../config/schema";
import {
  catalogLines,
  filterRegistry,
  mcpRegistryEntries,
  mcpToolDefinitions,
  schemaFor,
  TOOL_REGISTRY,
  type ToolRegistryEntry,
  toolsForWorktree,
} from "../../harness/tool-registry";
import type { ExternalToolScope, } from "../../harness/tool-scope";
import { executePluginTool, } from "../../plugins/tool-executor";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { jsonStringifyOr, safeJsonParse, } from "../../utils";
import {
  type CommandContext,
  type CommandHandler,
  type CommandResult,
  registerCommand,
  satisfiesRole,
} from "./registry";

import {
  type RepoAccessPrincipal,
  resolveTurnWorktreeRoot,
  type TurnWorktreeRootResolution,
} from "../../integrations/harness/repo-access/principal-scope";

import { resolve, } from "node:path";
import {
  CTX_CALL,
  ctxCallTool,
  externalToolsEnabled,
  RTK_RUN,
  rtkRunTool,
} from "../../harness/external-tools";
import { resolveUserWorktreeGrant, } from "../../integrations/harness/repo-access/user-worktree-grants";

import { ChatParticipantRole, } from "../../db/enums";
import { can, } from "../../users/permissions";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 305
// Raised from default 250: principal-scope threading (scope+principal on the
// --worktree command path) grew this cohesive command file this branch.
/**
 * /rtk and /ctx — chat commands for the opt-in rtk/lean-ctx tools.
 *
 * so argv, allowlists, path scope, env scrubbing and timeouts cannot drift.
 * Output comes back as a system message: dispatchCommand inserts it into the
 * chat row set, which is what the web assistant and TUI both render.
 */

/** Chat rows stay readable; the tool result itself is already capped at 64 KiB. */
const CHAT_OUTPUT_LIMIT = 8000;

/** Shared refusal text for every user-worktree denial. */
const WORKTREE_DENIED = "no server-issued worktree assignment for this command";

/** The one lean-ctx tool that mutates files (HR-7); everything else stays read-only. */
const CTX_PATCH = "ctx_patch";

/**
 * Write grant for {@link CTX_PATCH}: "may modify repository context files inside a
 * server-issued worktree". Granted only via `*` (admin/solo/tester) like admin.backup.
 */
const CTX_PATCH_PERMISSION = "admin.worktree";

/**
 * Whether the session carries a server-issued worktree assignment. Non-worktree
 * sessions never receive the ctx tools — read-only included.
 */
function worktreeSession(ctx: CommandContext,): boolean {
  const principal = ctx.principal;
  if (!principal) { return false; }
  return typeof principal.agentWorktree === "string" || principal.kind === "internal-service";
}

/** Injection seams so tests never spawn rtk/lean-ctx or depend on process env. */
export interface ExternalCommandDeps {
  readonly enabled?: () => boolean;
  readonly rtkTool?: ToolDefinition;
  readonly ctxTool?: ToolDefinition;
  readonly execute?: typeof executePluginTool;
  /** Server-issued scope for `--worktree`; never derived from chat input. */
  readonly principal?: RepoAccessPrincipal;
  /** Server-issued grant lookup for user principals lacking an assignment. */
  readonly resolveGrant?: typeof resolveUserWorktreeGrant;
  /** Test seams; production uses the real resolver and rooted tool factory. */
  readonly resolveWorktree?: (
    ref: string,
    principal: RepoAccessPrincipal,
  ) => Promise<TurnWorktreeRootResolution>;
  readonly toolsForRoot?: (root: string,) => readonly ToolDefinition[];
  /** Registry entries the /tools surface resolves against (test seam). */
  registry?: readonly ToolRegistryEntry[];
  /** MCP config/definition seams; production reads `[mcp]` and the bridge lazily. */
  readonly mcpConfig?: McpConfig;
  readonly mcpTools?: readonly ToolDefinition[];
}

// ToolExecutionContext carries the typed `scope` (packages/plugins types).
function toolContext(ctx: CommandContext, scope?: ExternalToolScope,): ToolExecutionContext | undefined {
  if (!ctx.db) { return undefined; }
  const effectiveScope = scope ?? ctx.scope;
  return {
    db: ctx.db,
    actorId: ctx.userId ?? ctx.chatId,
    chatId: ctx.chatId,
    // The principal-aware guard needs a root: a user principal is denied
    // without one, so it only rides along when a scope was resolved.
    ...(effectiveScope === undefined ? {} : {
      scope: effectiveScope,
      ...(ctx.principal === undefined ? {} : { principal: ctx.principal, }),
    }),
  };
}

function formatResult(label: string, result: ToolResult,): CommandResult {
  const raw = result.content;
  const body = raw.length > CHAT_OUTPUT_LIMIT
    ? `${raw.slice(0, CHAT_OUTPUT_LIMIT,)}\n… truncated after ${CHAT_OUTPUT_LIMIT} characters`
    : raw;

  const prefix = result.isError === true ? `**${label} failed**` : `**${label}**`;
  return { systemMessage: `${prefix}\n${body}`, handled: true, untrusted: true, };
}

function disabledResult(name: string,): CommandResult {
  return { systemMessage: `\`/${name}\` is unavailable. Set LOOP_LORE_EXTERNAL_TOOLS=1 to enable it.`, handled: true, };
}

function worktreeRefusal(code: string, message: string,): CommandResult {
  return { systemMessage: `**Worktree refused:** ${code}: ${message}`, handled: true, };
}

/** Upgrade an unassigned user principal from a live grant, or deny the turn. */
async function grantedPrincipal(
  ctx: CommandContext,
  deps: ExternalCommandDeps,
  ref: string,
): Promise<{ ok: true; principal: RepoAccessPrincipal | undefined } | { ok: false; result: CommandResult }> {
  const fromCtx = ctx.principal;
  if (!fromCtx || (fromCtx.kind !== "user" && fromCtx.kind !== "user-worktree") || fromCtx.agentWorktree) {
    return { ok: true, principal: ctx.principal ?? deps.principal, };
  }

  const userId = fromCtx.userId ?? ctx.userId;
  if (typeof userId !== "string" || !ctx.db) {
    return { ok: false, result: worktreeRefusal("worktree_denied", WORKTREE_DENIED,), };
  }

  const grant = await (deps.resolveGrant ?? resolveUserWorktreeGrant)({ database: ctx.db, userId, worktreeRef: ref, },);
  if (!grant.ok) { return { ok: false, result: worktreeRefusal("worktree_denied", WORKTREE_DENIED,), }; }
  const path = resolve(process.cwd(), "tree", grant.grant.worktreeRef,);
  return { ok: true, principal: { ...fromCtx, agentWorktree: path, }, };
}

/** Build both handlers; defaults use the real registered tools. */
export function createExternalToolCommands(deps: ExternalCommandDeps = {},) {
  const enabled = deps.enabled ?? externalToolsEnabled;
  const rtkTool = deps.rtkTool ?? rtkRunTool;
  const ctxTool = deps.ctxTool ?? ctxCallTool;
  const execute = deps.execute ?? executePluginTool;
  const mcpOptions = { config: deps.mcpConfig, tools: deps.mcpTools, };

  /** Resolve an optional `--worktree` flag; no flag keeps the default tools. */
  const resolveInvocation = async (
    ctx: CommandContext,
    args: readonly string[],
  ): Promise<
    | {
      ok: true;
      rtkTool: ToolDefinition;
      ctxTool: ToolDefinition;
      args: readonly string[];
      scope?: ExternalToolScope;
      rooted: boolean;
    }
    | { ok: false; result: CommandResult }
  > => {
    const ref = ctx.namedArgs?.worktree;
    if (ref === undefined || ref === "") {
      return { ok: true, rtkTool, ctxTool, args, rooted: false, };
    }

    if (typeof ref !== "string") {
      return { ok: false, result: worktreeRefusal("worktree_ref_invalid", "worktree ref must be a string",), };
    }

    const granted = await grantedPrincipal(ctx, deps, ref,);
    if (!granted.ok) { return { ok: false, result: granted.result, }; }
    let principal = granted.principal;

    if (!principal || (principal.kind === "internal-service" ? !ctx.principal : !principal.agentWorktree)) {
      return { ok: false, result: worktreeRefusal("worktree_denied", WORKTREE_DENIED,), };
    }

    const resolution = deps.resolveWorktree
      ? await deps.resolveWorktree(ref, principal,)
      : await resolveTurnWorktreeRoot({ principal, worktreeRef: ref, repoRoot: process.cwd(), },);

    if (!resolution.ok) {
      return { ok: false, result: worktreeRefusal(resolution.code, resolution.message,), };
    }

    // hint: Logic changed on both sides. Requires understanding intent of each change.
    // Rooted tools carry the caller's real chat role plus the site-level
    // write grant: ctx_call is declared write-capable, so a guest or an
    // ungranted member gets only the read-only subset. No per-command case.
    const rootedFilter = { role: ctx.roleInChat, allowWrite: can(ctx.userRole, CTX_PATCH_PERMISSION,), };
    const rooted = deps.toolsForRoot
      ? deps.toolsForRoot(resolution.root,)
      : toolsForWorktree(resolution.root, {}, rootedFilter,);

    const rootedRtk = rooted.find((tool,) => tool.name === RTK_RUN);
    const rootedCtx = rooted.find((tool,) => tool.name === CTX_CALL);
    if (!rootedRtk || !rootedCtx) {
      return { ok: false, result: worktreeRefusal("worktree_denied", "worktree tools unavailable",), };
    }

    return {
      ok: true,
      rtkTool: rootedRtk,
      ctxTool: rootedCtx,
      args: ctx.positionalArgs ?? args,
      scope: { cwd: resolution.root, root: resolution.root, env: process.env, },
      rooted: true,
    };
  };

  const rtk: CommandHandler = async (args, ctx,) => {
    if (!enabled()) { return disabledResult("rtk",); }
    const invocation = await resolveInvocation(ctx, args,);
    if (!invocation.ok) { return invocation.result; }
    const effective = invocation.args;
    if (effective.length === 0) {
      return { systemMessage: "Usage: /rtk <subcommand> [args…] — read-only rtk commands only.", handled: true, };
    }

    return formatResult(
      `rtk ${effective[0]}`,
      await execute(invocation.rtkTool, { argv: [...effective,], }, toolContext(ctx, invocation.scope,),),
    );
  };

  const ctx: CommandHandler = async (args, ctx,) => {
    if (!enabled()) { return disabledResult("ctx",); }
    const invocation = await resolveInvocation(ctx, args,);
    if (!invocation.ok) { return invocation.result; }
    // HR-7: /ctx runs only against a server-resolved worktree root — sessions
    // without one are refused entirely, read-only tools included.
    if (!invocation.rooted) {
      return worktreeRefusal("worktree_denied", WORKTREE_DENIED,);
    }

    const [tool, ...rest] = invocation.args;
    if (!tool || rest.length === 0) {
      return { systemMessage: 'Usage: /ctx <tool> <json-args> — e.g. /ctx ctx_tree {"path":"."}', handled: true, };
    }

    // ctx_patch mutates worktree files: Member-or-above in the chat AND the
    // site-level admin.worktree write grant. Same refusal shape as the other
    // denied tools — never a throw.
    if (tool === CTX_PATCH) {
      if (!satisfiesRole(ctx.roleInChat, ChatParticipantRole.Member,)) {
        return worktreeRefusal("role_denied", "ctx_patch requires at least chat member role",);
      }

      if (!can(ctx.userRole, CTX_PATCH_PERMISSION,)) {
        return worktreeRefusal("permission_denied", "ctx_patch requires the admin.worktree grant",);
      }
    }

    const parsedResult = safeJsonParse<unknown>(rest.join(" ",),);
    if (!parsedResult.ok) {
      return { systemMessage: "Invalid JSON args for /ctx.", handled: true, };
    }

    const parsed = parsedResult.value;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed,)) {
      return { systemMessage: "/ctx args must be a JSON object.", handled: true, };
    }

    return formatResult(
      tool,
      await execute(
        invocation.ctxTool,
        { tool, args: parsed as Record<string, unknown>, },
        toolContext(ctx, invocation.scope,),
      ),
    );
  };

  // Catalog by default; one tool's full schema when named.
  const tools: CommandHandler = async (args, ctx,) => {
    if (!enabled()) { return disabledResult("tools",); }
    const [selector,] = args;
    const role = ctx.userRole ?? null;
    // ctx tools are worktree-only (HR-7): a session without a server-issued
    // worktree assignment never sees them in the catalog or schema expansion.
    const scoped = (deps.registry ?? TOOL_REGISTRY).filter(
      (entry,) => worktreeSession(ctx,) || entry.name !== CTX_CALL,
    );

    const registry = [...scoped, ...mcpRegistryEntries(mcpOptions,),];
    const mcpDefinitions = Object.fromEntries(mcpToolDefinitions(mcpOptions,).map((tool,) => [tool.name, tool,]),);
    if (selector) {
      // Schema expansion is role-filtered like the catalog: a tool above the
      // caller's rank is simply unknown to them.
      const schema = schemaFor(selector, filterRegistry({ role, allowWrite: true, }, registry,), mcpDefinitions,);
      if (!schema) {
        const known = filterRegistry({ role, allowWrite: true, }, registry,).map((e,) => e.name).join(", ",) || "none";
        return { systemMessage: `Unknown tool ${selector}. Registered: ${known}.`, handled: true, };
      }

      return formatResult(`tool ${selector}`, { content: jsonStringifyOr(schema, "{}",), isError: false, },);
    }

    const lines = catalogLines(filterRegistry({ role, allowWrite: true, }, registry,),);
    return {
      systemMessage: lines.length > 0 ? `**Tools**\n${lines.join("\n",)}` : "No tools available for your role.",
      handled: true,
    };
  };

  // /mcp calls a bridge-registered tool through the same executor as /rtk
  // and /ctx — no second execution path, and no connection made here.
  const mcp: CommandHandler = async (args, ctx,) => {
    if (!enabled()) { return disabledResult("mcp",); }
    const [name, ...rest] = args;
    if (!name || rest.length === 0) {
      return { systemMessage: "Usage: /mcp <namespace__tool> <json-args>", handled: true, };
    }

    const parsedResult = safeJsonParse<unknown>(rest.join(" ",),);
    if (!parsedResult.ok) { return { systemMessage: "Invalid JSON args for /mcp.", handled: true, }; }
    const parsed = parsedResult.value;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed,)) {
      return { systemMessage: "/mcp args must be a JSON object.", handled: true, };
    }

    const defs = mcpToolDefinitions(mcpOptions,);
    const tool = defs.find((def,) => def.name === name);
    if (!tool) {
      const known = defs.map((def,) => def.name).join(", ",) || "none";
      return { systemMessage: `Unknown MCP tool ${name}. Registered: ${known}.`, handled: true, };
    }

    return formatResult(name, await execute(tool, parsed as Record<string, unknown>, toolContext(ctx,),),);
  };

  return { rtk, ctx, tools, mcp, };
}

const commands = createExternalToolCommands();

// Hidden from the palette; direct slash input still fails closed until enabled.
registerCommand("rtk", commands.rtk, {
  available: false,
  requiredRole: "owner",
  capabilities: ["admin-only", "read-lore",],
  limits: { timeoutMs: 25_000, memoryMb: 256, },
},);

registerCommand("ctx", commands.ctx, {
  available: false,
  requiredRole: "owner",
  capabilities: ["admin-only", "read-lore", "write-lore",],
  limits: { timeoutMs: 25_000, memoryMb: 256, },
},);

// discover_tools: read-only catalog for every role; schema expansion is role-filtered.
registerCommand("tools", commands.tools, {
  available: false,
  capabilities: ["read-lore",],
  limits: { timeoutMs: 5_000, memoryMb: 64, },
},);

// MCP tools stay hidden like /rtk and /ctx; callers need the external flag.
registerCommand("mcp", commands.mcp, {
  available: false,
  requiredRole: "owner",
  capabilities: ["admin-only", "read-lore", "write-lore",],
  limits: { timeoutMs: 25_000, memoryMb: 64, },
},);
