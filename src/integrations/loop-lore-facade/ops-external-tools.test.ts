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
import { createLogger, } from "../../logger";
import { principalKind, type PrincipalKindLiteral, } from "../../middleware/principal-kind";
import { createRequestContext, } from "../../middleware/types";
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { type ExternalToolFacadeOptions, registerExternalToolOps, } from "./ops/external-tools";
import { createFacadeRegistry, runFacadeOp, } from "./registry";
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
