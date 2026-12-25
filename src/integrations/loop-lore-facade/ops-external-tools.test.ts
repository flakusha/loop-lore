// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ops-external-tools.test.ts — facade exposure of the opt-in rtk/lean-ctx tools.
// Parallel-safe: one :memory: DB per file, injected stub tools (no subprocess),
// injected env (no process.env mutation), fresh principal ids per test.
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { CTX_CALL, EXTERNAL_TOOLS_ENV, RTK_RUN, } from "../../harness/external-tools";
import type { RegistryFilter, } from "../../harness/tool-registry";
import {
  setRepoScopeRootDetectorForTests,
  type TurnWorktreeRootResolution,
} from "../../integrations/harness/repo-access/principal-scope";
import { createLogger, } from "../../logger";
import { principalKind, type PrincipalKindLiteral, } from "../../middleware/principal-kind";
import { createRequestContext, } from "../../middleware/types";
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { type ExternalToolFacadeOptions, registerExternalToolOps, } from "./ops/external-tools";
import { createFacadeRegistry, runFacadeOp, } from "./registry";
import type { FacadePrincipal, } from "./types";
import { facadeContextFromRequestContext, } from "./types";

let testDb: TestDb;
let db: Kysely<DB>;
let config: Config;

beforeAll(async () => {
  createLogger({ level: "error", },);
  testDb = await createTestDb();
  db = testDb.db;
  config = {} as Config;
},);

afterAll(async () => {
  await destroyTestDb(testDb,);
},);

interface CallRecord {
  params: Record<string, unknown>;
  actorId: string;
}

interface StubOptions {
  calls: CallRecord[];
  result?: ToolResult;
}

function stubTool(name: string, options: StubOptions,): ToolDefinition {
  return {
    name,
    description: `stub ${name}`,
    parameters: { type: "object", },
    handler: async (params, ctx,) => {
      options.calls.push({ params, actorId: ctx?.actorId ?? "?", },);
      return options.result ?? { content: `${name}:ok`, };
    },
  };
}

function buildRegistry(options: ExternalToolFacadeOptions,) {
  const calls: CallRecord[] = [];
  const registry = createFacadeRegistry();
  registerExternalToolOps(registry, { database: db, config, }, {
    ...options,
    tools: options.tools ?? [
      stubTool(RTK_RUN, { calls, },),
      stubTool(CTX_CALL, { calls, },),
    ],
  },);

  return { registry, calls, };
}

function ctxFor(kind: PrincipalKindLiteral, userId: string,) {
  const rc = createRequestContext({
    userId,
    userRole: "admin",
    sessionId: null,
    principalKind: principalKind(kind,),
  },);

  return facadeContextFromRequestContext({ ...rc, requestId: `req-${userId}`, }, db, config,);
}

const enabledEnv: NodeJS.ProcessEnv = { [EXTERNAL_TOOLS_ENV]: "1", };

describe("facade external-tool ops", () => {
  test("manifest exposes both harness ops", () => {
    const { registry, } = buildRegistry({ env: enabledEnv, },);
    const names = registry.manifest()
      .filter((entry,) => entry.domain === "harness")
      .map((entry,) => entry.name);

    expect(names,).toEqual(["harness.rtk_run", "harness.ctx_call",],);
  });

  test("non internal-service principal is refused before the tool runs", async () => {
    const { registry, calls, } = buildRegistry({ env: enabledEnv, },);
    const result = await runFacadeOp(
      registry,
      ctxFor("user", "u-user",),
      "harness.rtk_run",
      { argv: ["read", "a.ts",], },
    );

    expect(result.status,).toBe(403,);
    expect(calls.length,).toBe(0,);
  });

  test("flag off refuses even internal-service", async () => {
    const { registry, calls, } = buildRegistry({ env: { [EXTERNAL_TOOLS_ENV]: "0", }, },);
    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-off",),
      "harness.ctx_call",
      { tool: "ctx_read", args: {}, },
    );

    expect(result.status,).toBe(403,);
    expect(result.json,).toMatchObject({ error: "external_tools_disabled", },);
    expect(calls.length,).toBe(0,);
  });

  test("enabled internal-service call executes the injected tool", async () => {
    const { registry, calls, } = buildRegistry({ env: enabledEnv, },);
    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-on",),
      "harness.rtk_run",
      { argv: ["read", "a.ts",], },
    );

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.params,).toEqual({ argv: ["read", "a.ts",], },);
    expect(calls[0]?.actorId,).toBe("svc-on",);
  });

  test("non-object body is refused before the tool runs", async () => {
    const { registry, calls, } = buildRegistry({ env: enabledEnv, },);
    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-body",),
      "harness.ctx_call",
      ["read",],
    );

    expect(result.status,).toBe(400,);
    expect(calls.length,).toBe(0,);
  });

  test("tool errors surface as failed facade results", async () => {
    const calls: CallRecord[] = [];
    const registry = createFacadeRegistry();
    registerExternalToolOps(registry, { database: db, config, }, {
      env: enabledEnv,
      tools: [
        stubTool(RTK_RUN, { calls, },),
        stubTool(CTX_CALL, {
          calls,
          result: { content: '{"error":"boom"}', isError: true, },
        },),
      ],
    },);

    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-err",),
      "harness.ctx_call",
      { tool: "ctx_read", args: {}, },
    );

    expect(result.ok,).toBe(false,);
    expect(result.status,).toBe(400,);
  });
});

describe("facade external-tool worktree seams", () => {
  test("both ops publish the worktreeRef input schema", () => {
    const { registry, } = buildRegistry({ env: enabledEnv, },);
    for (const name of ["harness.rtk_run", "harness.ctx_call",]) {
      const schema = registry.resolve(name,)?.bodySchema as
        | { properties?: Record<string, { minLength?: number }> }
        | undefined;

      expect(schema?.properties?.worktreeRef,).toMatchObject({ minLength: 1, },);
    }
  });

  test("valid ref selects the rooted tool and strips the ref from tool params", async () => {
    const calls: CallRecord[] = [];
    const rootedCalls: CallRecord[] = [];
    const resolveArgs: Array<{ ref: string; principalKind: FacadePrincipal["kind"] }> = [];
    const rootedRoots: string[] = [];
    const registry = createFacadeRegistry();
    registerExternalToolOps(registry, { database: db, config, }, {
      env: enabledEnv,
      tools: [
        stubTool(RTK_RUN, { calls, },),
        stubTool(CTX_CALL, { calls, },),
      ],
      resolveWorktree: async (ref, principal,) => {
        resolveArgs.push({ ref, principalKind: principal.kind, },);
        return { ok: true, root: "/srv/tree/agent-x", branch: "agent-x", };
      },
      toolsForRoot: (root,) => {
        rootedRoots.push(root,);
        return [
          stubTool(RTK_RUN, { calls: rootedCalls, },),
          stubTool(CTX_CALL, { calls: rootedCalls, },),
        ];
      },
    },);

    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-root",),
      "harness.rtk_run",
      { argv: ["read", "a.ts",], worktreeRef: "agent-x", },
    );

    expect(result.ok,).toBe(true,);
    expect(resolveArgs,).toEqual([{ ref: "agent-x", principalKind: principalKind("internal-service",), },],);
    expect(rootedRoots,).toEqual(["/srv/tree/agent-x",],);
    expect(rootedCalls[0]?.params,).toEqual({ argv: ["read", "a.ts",], },);
    expect(calls.length,).toBe(0,);
  });

  test("invalid ref refuses with the resolver code and runs no tool", async () => {
    const calls: CallRecord[] = [];
    let rootedCalls = 0;
    const registry = createFacadeRegistry();
    registerExternalToolOps(registry, { database: db, config, }, {
      env: enabledEnv,
      tools: [
        stubTool(RTK_RUN, { calls, },),
        stubTool(CTX_CALL, { calls, },),
      ],
      resolveWorktree: async (): Promise<TurnWorktreeRootResolution> => ({
        ok: false,
        code: "worktree_ref_invalid",
        message: 'worktree ref "../other" is not a single segment',
      }),
      toolsForRoot: () => {
        rootedCalls += 1;
        return [];
      },
    },);

    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-bad-ref",),
      "harness.rtk_run",
      { argv: ["read", "a.ts",], worktreeRef: "../other", },
    );

    expect(result.status,).toBe(400,);
    expect(result.json,).toMatchObject({
      error: "worktree_refused",
      code: "worktree_ref_invalid",
      message: 'worktree ref "../other" is not a single segment',
    },);

    expect(calls.length,).toBe(0,);
    expect(rootedCalls,).toBe(0,);
  });

  test("no-ref path keeps injected tools and never calls the seams", async () => {
    const calls: CallRecord[] = [];
    let seamCalls = 0;
    const registry = createFacadeRegistry();
    registerExternalToolOps(registry, { database: db, config, }, {
      env: enabledEnv,
      tools: [
        stubTool(RTK_RUN, { calls, },),
        stubTool(CTX_CALL, { calls, },),
      ],
      resolveWorktree: async (): Promise<TurnWorktreeRootResolution> => {
        seamCalls += 1;
        return { ok: false, code: "worktree_denied", message: "no ref expected", };
      },
      toolsForRoot: () => {
        seamCalls += 1;
        return [];
      },
    },);

    const body = { tool: "ctx_read", args: { path: "a.ts", }, };
    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-no-ref",),
      "harness.ctx_call",
      body,
    );

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.params,).toEqual(body,);
    expect(seamCalls,).toBe(0,);
  });

  test("no-ref internal-service call still succeeds with the principal guard riding along", async () => {
    // Load-bearing: the detector seam belongs to the PRINCIPAL guard only —
    // the legacy worktree-scope guard has its own detector. Counting
    // invocations proves the executor consults the principal guard; if the
    // principal forwarding is reverted, the count stays 0 and this fails.
    let detectorCalls = 0;
    setRepoScopeRootDetectorForTests(() => {
      detectorCalls += 1;
      return process.cwd();
    },);

    try {
      const { registry, calls, } = buildRegistry({ env: enabledEnv, },);
      const result = await runFacadeOp(
        registry,
        ctxFor("internal-service", "svc-no-ref-principal",),
        "harness.rtk_run",
        { argv: ["read", "a.ts",], },
      );

      // The executor routes through assertParamsWithinPrincipalScope
      // (internal-service resolves the repo root via the principal guard).
      expect(result.ok,).toBe(true,);
      expect(calls[0]?.params,).toEqual({ argv: ["read", "a.ts",], },);

      expect(detectorCalls,).toBeGreaterThan(0,);
    } finally {
      setRepoScopeRootDetectorForTests(null,);
    }
  });

  test("no-ref external-agent principal is refused and a params.principal cannot widen it", async () => {
    const calls: CallRecord[] = [];
    const registry = createFacadeRegistry();
    registerExternalToolOps(registry, { database: db, config, }, {
      env: enabledEnv,
      tools: [
        stubTool(RTK_RUN, { calls, },),
        stubTool(CTX_CALL, { calls, },),
      ],
    },);

    // Direct handler call: authz separately refuses this kind upstream; here
    // we pin the handler-level defense so a future authz relaxation cannot
    // silently re-expose the unrooted legacy repo-root guard to agents.
    const agentCtx = ctxFor("external-agent", "tok-no-ref",);
    const op = registry.resolve("harness.rtk_run",);
    if (!op) { throw new Error("harness.rtk_run not registered",); }

    // A principal-shaped body key is inert: the handler uses only the
    // server-resolved ctx.principal, so the forged agentWorktree cannot
    // produce a scope (the AC: a param-supplied principal is ignored).
    const forgedBody = {
      argv: ["read", "a.ts",],
      principal: { kind: principalKind("external-agent",), agentWorktree: "/srv/tree/agent-x", },
    };

    const result = await op.handler(agentCtx, forgedBody,);

    expect(result.ok,).toBe(false,);
    expect(result.status,).toBe(400,);
    const content = (result.json as { content?: string }).content ?? "";
    expect(content,).toContain("agent_worktree_required",);
    expect(calls.length,).toBe(0,);
  });

  test("a params.principal key is inert data on the admitted path too", async () => {
    const { registry, calls, } = buildRegistry({ env: enabledEnv, },);
    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-forged-principal",),
      "harness.rtk_run",
      {
        argv: ["read", "a.ts",],
        principal: { kind: principalKind("user",), userId: "forged", },
      },
    );

    // The call executes under the server principal; the body key rides to
    // the handler as an ordinary parameter and grants nothing.
    expect(result.ok,).toBe(true,);
    expect(calls[0]?.actorId,).toBe("svc-forged-principal",);
  });
});

describe("facade external-tool chat role", () => {
  function roleRegistry(
    toolsForRoot: (root: string, filter: RegistryFilter,) => readonly ToolDefinition[],
  ) {
    const registry = createFacadeRegistry();
    registerExternalToolOps(registry, { database: db, config, }, {
      env: enabledEnv,
      tools: [
        stubTool(RTK_RUN, { calls: [], },),
        stubTool(CTX_CALL, { calls: [], },),
      ],
      resolveWorktree: async () => ({ ok: true, root: "/srv/tree/agent-x", branch: "agent-x", }),
      toolsForRoot,
    },);

    return registry;
  }

  test("a site admin role does not grant chat-admin in a non-admin chat", async () => {
    const userId = "u-site-admin-observer";
    const chatId = "chat-site-admin-observer";
    await insertUsers(db, "site-admin-observer", "Site Admin Observer", { id: userId, },);
    await insertActors(db, "Site Admin Observer", { id: userId, user_id: userId, owner_id: userId, },);
    await insertChats(db, "chat-site-admin-observer", userId, { id: chatId, },);
    await insertChatParticipants(db, chatId, userId, { role_in_chat: "observer", },);

    const filters: RegistryFilter[] = [];
    const registry = roleRegistry((_root, filter,) => {
      filters.push(filter,);
      return [];
    },);

    // ctxFor mints the principal with the SITE role "admin".
    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", userId,),
      "harness.ctx_call",
      { tool: "ctx_read", args: {}, worktreeRef: "agent-x", chatId, },
    );

    expect(filters,).toEqual([{ role: "observer", allowWrite: true, },],);
    expect(result.status,).toBe(403,);
    expect(result.json,).toMatchObject({ error: "role_denied", },);
  });

  test("a real chat admin still passes", async () => {
    const userId = "u-chat-owner";
    const chatId = "chat-chat-owner";
    await insertUsers(db, "chat-owner", "Chat Owner", { id: userId, },);
    await insertActors(db, "Chat Owner", { id: userId, user_id: userId, owner_id: userId, },);
    await insertChats(db, "chat-chat-owner", userId, { id: chatId, },);
    await insertChatParticipants(db, chatId, userId, { role_in_chat: "owner", },);

    const rootedCalls: CallRecord[] = [];
    const registry = roleRegistry(() => [stubTool(CTX_CALL, { calls: rootedCalls, },),]);

    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", userId,),
      "harness.ctx_call",
      { tool: "ctx_read", args: {}, worktreeRef: "agent-x", chatId, },
    );

    expect(result.ok,).toBe(true,);
    expect(rootedCalls.length,).toBe(1,);
  });

  test("no chat context leaves the role unknown and denies write tools", async () => {
    const filters: RegistryFilter[] = [];
    const registry = roleRegistry((_root, filter,) => {
      filters.push(filter,);
      return [];
    },);

    const result = await runFacadeOp(
      registry,
      ctxFor("internal-service", "svc-no-chat",),
      "harness.ctx_call",
      { tool: "ctx_read", args: {}, worktreeRef: "agent-x", },
    );

    expect(filters,).toEqual([{ role: null, allowWrite: true, },],);
    expect(result.status,).toBe(403,);
  });
});
