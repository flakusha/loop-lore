// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /rtk and /ctx — chat commands for the opt-in rtk/lean-ctx tools.
 *
 * Both commands reuse the ToolDefinitions registered for the model tool loop,
 * so argv, allowlists, path scope, env scrubbing and timeouts cannot drift.
 * Output comes back as a system message: dispatchCommand inserts it into the
 * chat row set, which is what the web assistant and TUI both render.
 */
import {
  catalogLines,
  filterRegistry,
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
} from "./registry";

import {
  type RepoAccessPrincipal,
  resolveTurnWorktreeRoot,
  type TurnWorktreeRootResolution,
} from "../../integrations/harness/repo-access/principal-scope";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * /rtk and /ctx — chat commands for the opt-in rtk/lean-ctx tools.
 *
 * so argv, allowlists, path scope, env scrubbing and timeouts cannot drift.
 * Output comes back as a system message: dispatchCommand inserts it into the
 * chat row set, which is what the web assistant and TUI both render.
 */

/** Chat rows stay readable; the tool result itself is already capped at 64 KiB. */
const CHAT_OUTPUT_LIMIT = 8000;

/** Injection seams so tests never spawn rtk/lean-ctx or depend on process env. */
export interface ExternalCommandDeps {
  readonly enabled?: () => boolean;
  readonly rtkTool?: ToolDefinition;
  readonly ctxTool?: ToolDefinition;
  readonly execute?: (
    tool: ToolDefinition,
    params: Record<string, unknown>,
    ctx?: ToolExecutionContext,
  ) => Promise<ToolResult>;
  /** Server-issued scope for `--worktree`; never derived from chat input. */
  readonly principal?: RepoAccessPrincipal;
  /** Test seams; production uses the real resolver and rooted tool factory. */
  readonly resolveWorktree?: (
    ref: string,
    principal: RepoAccessPrincipal,
  ) => Promise<TurnWorktreeRootResolution>;
  readonly toolsForRoot?: (root: string,) => readonly ToolDefinition[];
  /** Registry entries the /tools surface resolves against (test seam). */
  registry?: readonly ToolRegistryEntry[];
}

/** Local extension: harness tools read `scope` without a plugin-package change. */
interface ScopedToolExecutionContext extends ToolExecutionContext {
  readonly scope?: ExternalToolScope;
}

function toolContext(ctx: CommandContext,): ScopedToolExecutionContext | undefined {
  if (!ctx.db) { return undefined; }
  return {
    db: ctx.db,
    actorId: ctx.userId ?? ctx.chatId,
    chatId: ctx.chatId,
    ...(ctx.scope === undefined ? {} : { scope: ctx.scope, }),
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
  return {
    systemMessage: `\`/${name}\` is unavailable. Set LOOP_LORE_EXTERNAL_TOOLS=1 to enable it.`,
    handled: true,
  };
}

function worktreeRefusal(code: string, message: string,): CommandResult {
  return { systemMessage: `**Worktree refused:** ${code}: ${message}`, handled: true, };
}
/** Build both handlers; defaults use the real registered tools. */
export function createExternalToolCommands(deps: ExternalCommandDeps = {},): {
  readonly rtk: CommandHandler;
  readonly ctx: CommandHandler;
  readonly tools: CommandHandler;
} {
  const enabled = deps.enabled ?? externalToolsEnabled;
  const rtkTool = deps.rtkTool ?? rtkRunTool;
  const ctxTool = deps.ctxTool ?? ctxCallTool;
  const execute = deps.execute ?? executePluginTool;

  /** Resolve an optional `--worktree` flag; no flag keeps the default tools. */
  const resolveInvocation = async (
    ctx: CommandContext,
    args: readonly string[],
  ): Promise<
    | { ok: true; rtkTool: ToolDefinition; ctxTool: ToolDefinition; args: readonly string[] }
    | { ok: false; result: CommandResult }
  > => {
    const ref = ctx.namedArgs?.worktree;
    if (ref === undefined || ref === "") {
      return { ok: true, rtkTool, ctxTool, args, };
    }

    if (typeof ref !== "string") {
      return { ok: false, result: worktreeRefusal("worktree_ref_invalid", "worktree ref must be a string",), };
    }

    const principal = ctx.principal ?? deps.principal;
    if (!principal || (principal.kind === "internal-service" ? !ctx.principal : !principal.agentWorktree)) {
      return {
        ok: false,
        result: worktreeRefusal("worktree_denied", "no server-issued worktree assignment for this command",),
      };
    }

    const resolution = deps.resolveWorktree
      ? await deps.resolveWorktree(ref, principal,)
      : await resolveTurnWorktreeRoot({ principal, worktreeRef: ref, repoRoot: process.cwd(), },);

    if (!resolution.ok) {
      return { ok: false, result: worktreeRefusal(resolution.code, resolution.message,), };
    }

    const rooted = deps.toolsForRoot ? deps.toolsForRoot(resolution.root,) : toolsForWorktree(resolution.root,);
    const rootedRtk = rooted.find((tool,) => tool.name === RTK_RUN);
    const rootedCtx = rooted.find((tool,) => tool.name === CTX_CALL);
    if (!rootedRtk || !rootedCtx) {
      return { ok: false, result: worktreeRefusal("worktree_denied", "worktree tools unavailable",), };
    }

    return { ok: true, rtkTool: rootedRtk, ctxTool: rootedCtx, args: ctx.positionalArgs ?? args, };
  };

  const rtk: CommandHandler = async (args, ctx,) => {
    if (!enabled()) { return disabledResult("rtk",); }
    const invocation = await resolveInvocation(ctx, args,);
    if (!invocation.ok) { return invocation.result; }
    const effective = invocation.args;
    if (effective.length === 0) {
      return {
        systemMessage: "Usage: /rtk <subcommand> [args…] — read-only rtk commands only.",
        handled: true,
      };
    }

    return formatResult(
      `rtk ${effective[0]}`,
      await execute(invocation.rtkTool, { argv: [...effective,], }, toolContext(ctx,),),
    );
  };

  const ctx: CommandHandler = async (args, ctx,) => {
    if (!enabled()) { return disabledResult("ctx",); }
    const invocation = await resolveInvocation(ctx, args,);
    if (!invocation.ok) { return invocation.result; }
    const [tool, ...rest] = invocation.args;
    if (!tool || rest.length === 0) {
      return {
        systemMessage: 'Usage: /ctx <tool> <json-args> — e.g. /ctx ctx_tree {"path":"."}',
        handled: true,
      };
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
      await execute(invocation.ctxTool, { tool, args: parsed as Record<string, unknown>, }, toolContext(ctx,),),
    );
  };

  // discover_tools capability (chat surface): the filtered catalog by
  // default, one tool's full schema only when the caller names it.
  const tools: CommandHandler = async (args, ctx,) => {
    if (!enabled()) { return disabledResult("tools",); }
    const [selector,] = args;
    const role = ctx.userRole ?? null;
    const registry = deps.registry ?? TOOL_REGISTRY;
    if (selector) {
      // Schema expansion is role-filtered like the catalog: a tool above the
      // caller's rank is simply unknown to them.
      const schema = schemaFor(selector, filterRegistry({ role, allowWrite: true, }, registry,),);
      if (!schema) {
        return {
          systemMessage: `Unknown tool ${selector}. Registered: ${
            filterRegistry({ role, allowWrite: true, }, registry,).map((entry,) => entry.name).join(", ",) || "none"
          }.`,
          handled: true,
        };
      }

      return formatResult(`tool ${selector}`, { content: jsonStringifyOr(schema, "{}",), isError: false, },);
    }

    const lines = catalogLines(filterRegistry({ role, allowWrite: true, }, registry,),);
    return {
      systemMessage: lines.length > 0 ? `**Tools**\n${lines.join("\n",)}` : "No tools available for your role.",
      handled: true,
    };
  };

  return { rtk, ctx, tools, };
}

const commands = createExternalToolCommands();

// Hidden from the palette like other opt-in commands: direct slash input still
// reaches the handlers, which fail closed until the operator sets the flag.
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

// discover_tools surface — catalog is read-only, so it stays available to
// every chat role; schema expansion is role-filtered inside the handler.
registerCommand("tools", commands.tools, {
  available: false,
  capabilities: ["read-lore",],
  limits: { timeoutMs: 5_000, memoryMb: 64, },
},);
