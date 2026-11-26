// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/ops/external-tools.ts — opt-in rtk/lean-ctx
// facade ops. tools/list reuses the same ToolDefinitions the generation loop
// registers; execution goes through executePluginTool so path scoping and the
// timeout stay identical. Facade authz admits only internal-service; the
// handler re-checks the operator env flag before the tool runs.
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
import { executePluginTool, } from "../../../plugins/tool-executor";
import type { ToolDefinition, } from "../../../plugins/types";
import type { FacadeRegistry, } from "../registry";
import type { FacadeOp, FacadeResult, } from "../types";

export interface ExternalToolFacadeDeps {
  database: Kysely<DB>;
  config: Config;
}

/** Injection seams — tests avoid process env and real subprocesses. */
export interface ExternalToolFacadeOptions {
  env?: NodeJS.ProcessEnv;
  tools?: readonly ToolDefinition[];
}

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

/** Bind one shared ToolDefinition to a facade op handler. */
function makeHandler(
  tool: ToolDefinition,
  options: ExternalToolFacadeOptions,
): FacadeOp["handler"] {
  return async (ctx, body,) => {
    if (!externalToolsEnabled(options.env,)) { return disabledResult(tool.name,); }
    const valueIsObject = body !== null && typeof body === "object" && !Array.isArray(body,);
    if (!valueIsObject) { return invalidBodyResult(tool.name,); }

    const result = await executePluginTool(tool, body as Record<string, unknown>, {
      db: ctx.database,
      actorId: ctx.principal.userId ?? "internal-service",
      // These two tools ignore chatId; requestId satisfies the shared contract
      // without inventing a caller-supplied chat identity.
      chatId: ctx.requestId,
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
      handler: makeHandler(rtk, options,),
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
      handler: makeHandler(leanCtx, options,),
    },
  ];

  for (const op of ops) {
    const registered = registry.register(op,);
    if (!registered.ok) { throw new Error(registered.message,); }
  }
}
