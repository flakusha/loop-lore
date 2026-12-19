// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/ops/external-tools.ts — opt-in rtk/lean-ctx
// facade ops. tools/list reuses the same ToolDefinitions the generation loop
// registers; execution goes through executePluginTool so path scoping and the
// timeout stay identical. Facade authz admits only internal-service; the
// handler re-checks the operator env flag before the tool runs.
import { t, } from "elysia";
import type { Kysely, } from "kysely";
import { repoAccessPolicy, } from "../../../api-governance/rate-limiting/policies";
import type { Config, } from "../../../config/schema";
import type { DB, } from "../../../db/schema";
import {
  CTX_CALL,
  ctxCallTool,
  externalToolsEnabled,
  RTK_RUN,
  rtkRunTool,
} from "../../../harness/external-tools";
import { type RegistryFilter, toolsForWorktree, } from "../../../harness/tool-registry";
import {
  resolveTurnWorktreeRoot,
  type TurnWorktreeRootResolution,
} from "../../../integrations/harness/repo-access/principal-scope";
import { executePluginTool, } from "../../../plugins/tool-executor";
import type { ToolDefinition, } from "../../../plugins/types";
import type { FacadeRegistry, } from "../registry";
import type { FacadeOp, FacadePrincipal, FacadeResult, } from "../types";

export interface ExternalToolFacadeDeps {
  database: Kysely<DB>;
  config: Config;
}

/** Injection seams — tests avoid process env, real subprocesses and git worktree listing. */
export interface ExternalToolFacadeOptions {
  env?: NodeJS.ProcessEnv;
  tools?: readonly ToolDefinition[];
  resolveWorktree?: (
    ref: string,
    principal: FacadePrincipal,
  ) => Promise<TurnWorktreeRootResolution>;
  toolsForRoot?: (root: string, filter: RegistryFilter,) => readonly ToolDefinition[];
}

const ExternalToolBody = t.Object({
  worktreeRef: t.Optional(t.String({ minLength: 1, },),),
  chatId: t.Optional(t.String({ minLength: 1, },),),
},);

function disabledResult(name: string,): FacadeResult {
  return {
    ok: false,
    status: 403,
    json: {
      error: "external_tools_disabled",
      message: `facade op "${name}" requires LOOP_LORE_EXTERNAL_TOOLS=1`,
    },
  };
}

function invalidBodyResult(name: string,): FacadeResult {
  return {
    ok: false,
    status: 400,
    json: {
      error: "invalid_body",
      message: `facade op "${name}" requires a JSON object body`,
    },
  };
}

function worktreeRefusedResult(code: string, message: string,): FacadeResult {
  return {
    ok: false,
    status: 400,
    json: { error: "worktree_refused", code, message, },
  };
}

/**
 * The caller's chat-participant role, or null when no chat context is known.
 * Fail closed: the site user role (`users.role`) is NOT a chat role and never
 * stands in for one; a missing chatId or participant row is null, which the
 * registry ranks as guest.
 * @param database - Kysely handle
 * @param principal - the server-resolved facade principal
 * @param chatId - the chat the call is scoped to, when the caller supplied one
 * @returns the `chat_participants.role_in_chat` value, or null
 */
async function resolveChatRole(
  database: Kysely<DB>,
  principal: FacadePrincipal,
  chatId: string | undefined,
): Promise<string | null> {
  if (chatId === undefined || principal.userId === null) { return null; }
  const participant = await database
    .selectFrom("chat_participants",)
    .select("role_in_chat",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", principal.userId,)
    .executeTakeFirst();

  return participant?.role_in_chat ?? null;
}

/** Resolve one op's tool per call so a bare worktree ref can re-root it. */
function makeHandler(
  name: string,
  fallbackTool: ToolDefinition,
  options: ExternalToolFacadeOptions,
): FacadeOp["handler"] {
  return async (ctx, body,) => {
    if (!externalToolsEnabled(options.env,)) { return disabledResult(name,); }
    const valueIsObject = body !== null && typeof body === "object" && !Array.isArray(body,);
    if (!valueIsObject) { return invalidBodyResult(name,); }

    const params = { ...(body as Record<string, unknown>), };
    const ref = params.worktreeRef;
    const rawChatId = params.chatId;
    if (rawChatId !== undefined && (typeof rawChatId !== "string" || rawChatId.length === 0)) {
      return {
        ok: false,
        status: 400,
        json: {
          error: "invalid_body",
          message: `facade op "${name}" requires a non-empty chatId string`,
        },
      };
    }

    const chatId = rawChatId as string | undefined;
    let tool = fallbackTool;
    let admittedScope: { cwd: string; root: string; env: NodeJS.ProcessEnv } | undefined;
    if (ref !== undefined) {
      if (typeof ref !== "string" || ref.length === 0) {
        return {
          ok: false,
          status: 400,
          json: {
            error: "invalid_body",
            message: `facade op "${name}" requires a non-empty worktreeRef string`,
          },
        };
      }

      const resolveWorktree = options.resolveWorktree ?? (async (
        worktreeRef: string,
        principal: FacadePrincipal,
      ): Promise<TurnWorktreeRootResolution> =>
        resolveTurnWorktreeRoot({
          principal: {
            kind: principal.kind,
            userId: principal.userId,
            credentialId: principal.credentialId,
          },
          worktreeRef,
          repoRoot: process.cwd(),
        },));

      const resolution = await resolveWorktree(ref, ctx.principal,);
      if (!resolution.ok) { return worktreeRefusedResult(resolution.code, resolution.message,); }
      admittedScope = { cwd: resolution.root, root: resolution.root, env: process.env, };

      // The chat-participant role gates tool visibility; the site user role
      // never stands in for it. Unknown role ranks as guest (fail closed).
      const chatRole = await resolveChatRole(ctx.database, ctx.principal, chatId,);
      const filter: RegistryFilter = { role: chatRole, allowWrite: true, };
      const rooted = options.toolsForRoot
        ? options.toolsForRoot(resolution.root, filter,)
        : toolsForWorktree(resolution.root, {}, filter,);

      const rootedTool = rooted.find((candidate,) => candidate.name === fallbackTool.name);
      if (rootedTool === undefined) {
        return {
          ok: false,
          status: 403,
          json: {
            error: "role_denied",
            message: `facade op "${name}" is not granted to this chat role`,
          },
        };
      }

      tool = rootedTool;
    }

    // The ref and chat context are resolution inputs, never tool arguments.
    delete params.worktreeRef;
    delete params.chatId;
    // Without a ref the legacy detected-worktree guard applies — except the
    // principal still rides along for kinds whose resolver does not need a
    // declared root (internal-service resolves the repo root itself;
    // external-agent has no entitlement without an assigned worktree and is
    // refused). User-kind principals keep the legacy guard until project
    // spaces give them a declared root (the resolver denies `root_required`
    // otherwise, which would break today's unrooted calls).
    const unrootedPrincipal = ctx.principal.kind === "user" || ctx.principal.kind === "user-worktree"
      ? undefined
      : ctx.principal;

    const result = await executePluginTool(tool, params, {
      db: ctx.database,
      actorId: ctx.principal.userId ?? "internal-service",
      // These two tools ignore chatId; requestId satisfies the shared contract
      // without inventing a caller-supplied chat identity.
      chatId: ctx.requestId,
      // The resolved worktree root is the principal's admitted scope; without
      // a ref the legacy detected-worktree guard applies (unrootedPrincipal
      // still forwarded for kinds that resolve without a declared root).
      ...(admittedScope === undefined
        ? (unrootedPrincipal === undefined ? {} : { principal: unrootedPrincipal, })
        : { scope: admittedScope, principal: ctx.principal, }),
    },);

    return {
      ok: !result.isError,
      status: result.isError === true ? 400 : 200,
      json: {
        content: result.content,
        ...(result.metadata === undefined ? {} : { metadata: result.metadata, }),
      },
    };
  };
}

/**
 * Register the opt-in external-tool ops on the facade registry.
 * @param registry - facade registry
 * @param _deps - shared registration deps (context carries the DB)
 * @param options - env/tool injection seams
 * @throws {Error} when a required tool definition is missing or a name collides
 */
export function registerExternalToolOps(
  registry: FacadeRegistry,
  _deps: ExternalToolFacadeDeps,
  options: ExternalToolFacadeOptions = {},
): void {
  const tools = options.tools ?? [rtkRunTool, ctxCallTool,];
  const byName = new Map(tools.map((tool,) => [tool.name, tool,] as const),);
  const rtk = byName.get(RTK_RUN,);
  const leanCtx = byName.get(CTX_CALL,);
  if (rtk === undefined || leanCtx === undefined) {
    throw new Error("external tool ops require rtk_run and ctx_call definitions",);
  }

  const ops: FacadeOp[] = [
    {
      name: "harness.rtk_run",
      domain: "harness",
      summary: "Run a read-only rtk command on repository text",
      description:
        "Delegates to the same rtk_run tool the model sees: read-only subcommands only, argv-only spawn, scrubbed env. Requires LOOP_LORE_EXTERNAL_TOOLS=1 and the internal-service principal.",
      scope: "read",
      ratePolicy: repoAccessPolicy,
      annotations: { readOnlyHint: true, openWorldHint: true, },
      bodySchema: ExternalToolBody,
      handler: makeHandler("harness.rtk_run", rtk, options,),
    },
    {
      name: "harness.ctx_call",
      domain: "harness",
      summary: "Call a structured lean-ctx tool",
      description:
        "Delegates to the same ctx_call tool the model sees: anchored reads/patches, globs, search and graph queries. ctx_patch writes outside loop-lore; requires LOOP_LORE_EXTERNAL_TOOLS=1 and the internal-service principal.",
      scope: "chat-write",
      ratePolicy: repoAccessPolicy,
      annotations: { readOnlyHint: false, openWorldHint: true, },
      bodySchema: ExternalToolBody,
      handler: makeHandler("harness.ctx_call", leanCtx, options,),
    },
  ];

  for (const op of ops) {
    const registered = registry.register(op,);
    if (!registered.ok) { throw new Error(registered.message,); }
  }
}
