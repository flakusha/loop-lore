// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { mkdir, mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, resolve, } from "node:path";
import type { McpConfig, } from "../../config/schema";
import { ChatParticipantRole, } from "../../db/enums";
import { createRtkRunTool, CTX_CALL, RTK_RUN, } from "../../harness/external-tools";
import type { ExternalProcess, ExternalSpawnOptions, } from "../../harness/external-tools";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { createExternalToolCommands, } from "./external-tools";
import type { CommandContext, CommandResult, } from "./registry";
import "./index";
import { getCommandCapabilities, getCommandRequirement, } from "./registry";

import type {
  RepoAccessPrincipal,
  TurnWorktreeRootResolution,
} from "../../integrations/harness/repo-access/principal-scope";
import { principalKind, } from "../../middleware/principal-kind";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type {
  ResolveUserWorktreeGrantInput,
  UserWorktreeGrantResolution,
} from "../../integrations/harness/repo-access/user-worktree-grants";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

interface CallRecord {
  readonly name: string;
  readonly params: Record<string, unknown>;
}

function stubbed() {
  const calls: CallRecord[] = [];
  const execute = async (
    tool: ToolDefinition,
    params: Record<string, unknown>,
    _ctx?: ToolExecutionContext,
  ): Promise<ToolResult> => {
    calls.push({ name: tool.name, params, },);
    return { content: "ok output", metadata: { bytes: 9, }, };
  };

  const commands = createExternalToolCommands({ enabled: () => true, execute, },);
  return { calls, commands, };
}

const commandCtx = { chatId: "chat-1", };

function textStream(text: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(new TextEncoder().encode(text,),);
      controller.close();
    },
  },);
}

function fakeProducerSpawn(stdout: string,) {
  const calls: ExternalSpawnOptions[] = [];
  const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
    calls.push(opts,);
    return {
      stdout: textStream(stdout,),
      stderr: textStream("",),
      exited: Promise.resolve(0,),
      kill: () => {},
    };
  };

  return { calls: () => calls, spawn, };
}

describe("external tool chat commands", () => {
  test("rtk forwards argv to the shared tool definition", async () => {
    const { calls, commands, } = stubbed();
    const result = await commands.rtk(["status", "--short",], commandCtx,);
    expect(result.handled,).toBe(true,);
    expect(calls,).toEqual([{ name: "rtk_run", params: { argv: ["status", "--short",], }, },],);
    expect(result.systemMessage,).toContain("ok output",);
    // Untrusted tool output must not replay as system-priority chat history.
    expect(result.untrusted,).toBe(true,);
  });

  test("ctx parses a JSON object into tool args (worktree-rooted)", async () => {
    const calls: WorktreeCall[] = [];
    const commands = createExternalToolCommands({
      enabled: () => true,
      execute: async (tool, params,) => {
        calls.push({ tool, params, },);
        return { content: "ok output", };
      },
      resolveWorktree: async () => okResolution,
      toolsForRoot: () => [stubTool(RTK_RUN,), stubTool(CTX_CALL,),],
    },);

    const result = await commands.ctx(["ctx_tree", '{"path":"."}', "--worktree", "agent-1",], {
      chatId: "chat-1",
      namedArgs: { worktree: "agent-1", },
      positionalArgs: ["ctx_tree", '{"path":"."}',],
      principal: assignedPrincipal,
    },);

    expect(result.handled,).toBe(true,);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.tool.name,).toBe(CTX_CALL,);
    expect(calls[0]?.params,).toEqual({ tool: "ctx_tree", args: { path: ".", }, },);
  });

  test("disabled flag fails closed without executing", async () => {
    const calls: CallRecord[] = [];
    const commands = createExternalToolCommands({
      enabled: () => false,
      execute: async (tool, params,) => {
        calls.push({ name: tool.name, params, },);
        return { content: "should not run", };
      },
    },);

    const result = await commands.rtk(["status",], commandCtx,);
    expect(calls,).toEqual([],);
    expect(result.systemMessage,).toContain("LOOP_LORE_EXTERNAL_TOOLS=1",);
  });

  test("malformed ctx args never reach the tool", async () => {
    const calls: WorktreeCall[] = [];
    const commands = createExternalToolCommands({
      enabled: () => true,
      execute: async (tool, params,) => {
        calls.push({ tool, params, },);
        return { content: "ok output", };
      },
      resolveWorktree: async () => okResolution,
      toolsForRoot: () => [stubTool(RTK_RUN,), stubTool(CTX_CALL,),],
    },);

    const worktreeCtx = {
      chatId: "chat-1",
      namedArgs: { worktree: "agent-1", },
      principal: assignedPrincipal,
    };

    const badJson = await commands.ctx(["ctx_tree", "{oops", "--worktree", "agent-1",], {
      ...worktreeCtx,
      positionalArgs: ["ctx_tree", "{oops",],
    },);

    const wrongShape = await commands.ctx(["ctx_tree", "[]", "--worktree", "agent-1",], {
      ...worktreeCtx,
      positionalArgs: ["ctx_tree", "[]",],
    },);

    expect(calls,).toEqual([],);
    expect(badJson.systemMessage,).toContain("Invalid JSON",);
    expect(wrongShape.systemMessage,).toContain("JSON object",);
  });

  test("empty rtk argv is rejected before execution", async () => {
    const { calls, commands, } = stubbed();
    const result = await commands.rtk([], commandCtx,);
    expect(calls,).toEqual([],);
    expect(result.systemMessage,).toContain("Usage: /rtk",);
  });

  test("registrations stay admin-only and chat-owner gated", () => {
    expect(getCommandRequirement("rtk",),).toBe("owner",);
    expect(getCommandRequirement("ctx",),).toBe("owner",);
    expect(getCommandCapabilities("rtk",)?.tags,).toContain("admin-only",);
    expect(getCommandCapabilities("ctx",)?.tags,).toContain("admin-only",);
  });

  test("real command producer forwards scoped cwd/env and refuses an unshared cwd", async () => {
    const base = await mkdtemp(join(tmpdir(), "ll-scope-prod-",),);
    const root = join(base, "agent",);
    const shared = join(base, "shared",);
    const outside = join(base, "outside",);
    await Promise.all([mkdir(root,), mkdir(shared,), mkdir(outside,),],);
    process.env.SERVER_ONLY_SECRET = "must-not-leak";
    process.env.AUTH_JWT_SECRET = "server-only";

    try {
      const fake = fakeProducerSpawn("shared-ok",);
      const rtkTool = createRtkRunTool({ spawn: fake.spawn, cwd: join(base, "server",), },);
      const commands = createExternalToolCommands({ enabled: () => true, rtkTool, },);
      const scopedCtx: CommandContext = {
        chatId: "chat-1",
        db: {} as never,
        scope: { cwd: shared, root, sharedRoot: shared, env: { SCOPED_VAR: "visible", }, },
      };

      const sharedResult = await commands.rtk(["status",], scopedCtx,);
      expect(sharedResult.systemMessage,).toContain("shared-ok",);
      expect(fake.calls().length,).toBe(1,);
      expect(fake.calls()[0]?.cwd,).toBe(shared,);
      expect(fake.calls()[0]?.env.SCOPED_VAR,).toBe("visible",);
      expect(fake.calls()[0]?.env.SERVER_ONLY_SECRET,).toBeUndefined();
      expect(fake.calls()[0]?.env.AUTH_JWT_SECRET,).toBeUndefined();

      const escaped: CommandContext = {
        ...scopedCtx,
        scope: { cwd: outside, root, env: { SCOPED_VAR: "visible", }, },
      };

      const denied = await commands.rtk(["status",], escaped,);
      expect(denied.systemMessage,).toContain("allowed root",);
      expect(fake.calls().length,).toBe(1,);
    } finally {
      delete process.env.SERVER_ONLY_SECRET;
      delete process.env.AUTH_JWT_SECRET;
      await rm(base, { recursive: true, force: true, },);
    }
  });
});

interface WorktreeCall {
  readonly tool: ToolDefinition;
  readonly params: Record<string, unknown>;
}

const assignedPrincipal: RepoAccessPrincipal = {
  kind: principalKind("user",),
  userId: "u-1",
  agentWorktree: "/repo/tree/agent-1",
};

const resolvedRoot = "/repo/tree/agent-1";

function stubTool(name: string,): ToolDefinition {
  return {
    name,
    description: name,
    parameters: {},
    handler: async () => ({ content: "ok", }),
  };
}

function worktreeStub(
  resolution: TurnWorktreeRootResolution,
  overrides: {
    readonly omitPrincipal?: boolean;
    readonly principal?: RepoAccessPrincipal;
    readonly tools?: readonly ToolDefinition[];
  } = {},
) {
  const calls: WorktreeCall[] = [];
  const seen: { ref?: string; principal?: RepoAccessPrincipal; root?: string } = {};
  const defaultRtk = stubTool(RTK_RUN,);
  const defaultCtx = stubTool(CTX_CALL,);
  const rootedRtk = stubTool(RTK_RUN,);
  const rootedCtx = stubTool(CTX_CALL,);
  const rooted = overrides.tools ?? [rootedRtk, rootedCtx,];
  const commands = createExternalToolCommands({
    enabled: () => true,
    rtkTool: defaultRtk,
    ctxTool: defaultCtx,
    execute: async (tool, params,) => {
      calls.push({ tool, params, },);
      return { content: "ok output", };
    },
    principal: overrides.omitPrincipal ? undefined : overrides.principal ?? assignedPrincipal,
    resolveWorktree: async (ref, principal,) => {
      seen.ref = ref;
      seen.principal = principal;
      return resolution;
    },
    toolsForRoot: (root,) => {
      seen.root = root;
      return rooted;
    },
  },);

  return { calls, commands, defaultRtk, rootedRtk, rootedCtx, seen, };
}

const okResolution: TurnWorktreeRootResolution = {
  ok: true,
  root: resolvedRoot,
  branch: "agent-1",
};

const flaggedCtx = {
  chatId: "chat-1",
  namedArgs: { worktree: "agent-1", },
  positionalArgs: ["status",],
  principal: assignedPrincipal,
};

const depsOnlyCtx = { ...flaggedCtx, principal: undefined, };
describe("worktree-scoped external tool commands", () => {
  test("--worktree without a server-issued principal refuses and runs no tool", async () => {
    const { calls, commands, } = worktreeStub(okResolution, { omitPrincipal: true, },);
    const result = await commands.rtk(["status", "--worktree", "agent-1",], depsOnlyCtx,);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain(
      "**Worktree refused:** worktree_denied: no server-issued worktree assignment for this command",
    );

    expect(calls,).toEqual([],);
  });

  test("internal-service and unassigned principals cannot mint a worktree scope", async () => {
    const service: RepoAccessPrincipal = { kind: principalKind("internal-service",), userId: null, };
    const unassigned: RepoAccessPrincipal = { kind: principalKind("user",), userId: "u-2", };
    for (const principal of [service, unassigned,]) {
      const { calls, commands, } = worktreeStub(okResolution, { principal, },);
      const result = await commands.rtk(["status",], depsOnlyCtx,);
      expect(result.systemMessage,).toContain("**Worktree refused:** worktree_denied",);
      expect(calls,).toEqual([],);
    }
  });

  test("ctx-supplied internal-service principal runs rooted tools without agentWorktree", async () => {
    const service: RepoAccessPrincipal = { kind: principalKind("internal-service",), userId: "sys-1", };
    const { calls, commands, rootedRtk, seen, } = worktreeStub(okResolution, { omitPrincipal: true, },);
    const result = await commands.rtk(["status", "--worktree", "agent-1",], {
      ...flaggedCtx,
      principal: service,
    },);

    expect(result.systemMessage,).toContain("ok output",);
    expect(seen.root,).toBe(resolvedRoot,);
    expect(seen.principal,).toBe(service,);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.tool,).toBe(rootedRtk,);
  });

  test("non-string worktree flag is refused before resolution", async () => {
    const { calls, commands, seen, } = worktreeStub(okResolution,);
    const result = await commands.rtk(["status",], {
      ...flaggedCtx,
      namedArgs: { worktree: 42, },
    },);

    expect(result.systemMessage,).toContain("**Worktree refused:** worktree_ref_invalid",);
    expect(seen.ref,).toBeUndefined();
    expect(calls,).toEqual([],);
  });

  test("resolver refusal is surfaced and no tool executes", async () => {
    const denial: TurnWorktreeRootResolution = {
      ok: false,
      code: "worktree_denied",
      message: 'worktree "agent-1" is not the principal\'s assigned worktree',
    };

    const { calls, commands, seen, } = worktreeStub(denial,);
    const result = await commands.rtk(["status",], flaggedCtx,);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain(`**Worktree refused:** worktree_denied: ${denial.message}`,);
    expect(seen.ref,).toBe("agent-1",);
    expect(seen.principal,).toBe(assignedPrincipal,);
    expect(calls,).toEqual([],);
  });

  test("matching assignment runs the rooted rtk tool at the resolved cwd", async () => {
    const { calls, commands, rootedRtk, seen, } = worktreeStub(okResolution,);
    const result = await commands.rtk(["status", "--worktree", "agent-1",], {
      chatId: "chat-1",
      namedArgs: { worktree: "agent-1", },
      positionalArgs: ["status", "--short",],
    },);

    expect(result.systemMessage,).toContain("ok output",);
    expect(seen.root,).toBe(resolvedRoot,);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.tool,).toBe(rootedRtk,);
    expect(calls[0]?.params,).toEqual({ argv: ["status", "--short",], },);
  });

  test("matching assignment runs the rooted ctx tool with flag-free JSON args", async () => {
    const { calls, commands, rootedCtx, seen, } = worktreeStub(okResolution,);
    const result = await commands.ctx(["ctx_tree", '{"path":"."}', "--worktree", "agent-1",], {
      chatId: "chat-1",
      namedArgs: { worktree: "agent-1", },
      positionalArgs: ["ctx_tree", '{"path":"."}',],
    },);

    expect(result.systemMessage,).toContain("ok output",);
    expect(seen.root,).toBe(resolvedRoot,);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.tool,).toBe(rootedCtx,);
    expect(calls[0]?.params,).toEqual({ tool: "ctx_tree", args: { path: ".", }, },);
  });

  test("no flag keeps the default tools and forwards the original args", async () => {
    const { calls, commands, defaultRtk, seen, } = worktreeStub(okResolution,);
    const result = await commands.rtk(["status",], {
      chatId: "chat-1",
      positionalArgs: ["status", "--short",],
    },);

    expect(result.systemMessage,).toContain("ok output",);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.tool,).toBe(defaultRtk,);
    expect(calls[0]?.params,).toEqual({ argv: ["status",], },);
    expect(seen.root,).toBeUndefined();
  });
});

/** Hook tests use a throwing DB sentinel: any accidental read fails the test. */
const throwingDb = {
  selectFrom: () => {
    throw new Error("unexpected DB read",);
  },
} as unknown as Kysely<DB>;

const grantedResolution: UserWorktreeGrantResolution = {
  ok: true,
  grant: {
    id: "grant-1",
    userId: "u-1",
    worktreeRef: "agent-1",
    grantedBy: "admin-1",
    grantedAt: "2026-01-01 00:00:00",
    expiresAt: null,
    revokedAt: null,
    revokedBy: null,
  },
};

function refused(code: "no_active_grant" | "worktree_ref_invalid" | "worktree_mismatch",): UserWorktreeGrantResolution {
  return { ok: false, code, message: `grant ${code}`, };
}

const grantPrincipal: RepoAccessPrincipal = { kind: principalKind("user",), userId: "u-1", };

interface GrantSeen {
  readonly refs: string[];
  readonly userIds: string[];
  grantCalls: number;
  principal?: RepoAccessPrincipal;
  root?: string;
}

function grantStub(
  resolution: UserWorktreeGrantResolution,
  overrides: {
    readonly principal?: RepoAccessPrincipal;
    readonly omitPrincipal?: boolean;
    readonly noDb?: boolean;
  } = {},
) {
  const calls: WorktreeCall[] = [];
  const seen: GrantSeen = { refs: [], userIds: [], grantCalls: 0, };
  const rootedRtk = stubTool(RTK_RUN,);
  const rootedCtx = stubTool(CTX_CALL,);
  const commands = createExternalToolCommands({
    enabled: () => true,
    execute: async (tool, params,) => {
      calls.push({ tool, params, },);
      return { content: "ok output", };
    },
    resolveGrant: async (input: ResolveUserWorktreeGrantInput,) => {
      seen.grantCalls += 1;
      seen.refs.push(input.worktreeRef,);
      seen.userIds.push(input.userId,);
      return resolution;
    },
    resolveWorktree: async (_ref, principal,) => {
      seen.principal = principal;
      return okResolution;
    },
    toolsForRoot: (root,) => {
      seen.root = root;
      return [rootedRtk, rootedCtx,];
    },
  },);

  const ctx = {
    chatId: "chat-1",
    namedArgs: { worktree: "agent-1", },
    positionalArgs: ["status", "--short",],
    principal: overrides.omitPrincipal ? undefined : overrides.principal ?? grantPrincipal,
    db: overrides.noDb ? undefined : throwingDb,
    userId: "ctx-user-1",
  };

  return { calls, commands, ctx, rootedRtk, seen, };
}

describe("granted user worktree invocation", () => {
  test("a live grant roots the tool at a path built from the stored bare ref", async () => {
    for (const kind of ["user", "user-worktree",] as const) {
      const principal: RepoAccessPrincipal = { kind: principalKind(kind,), userId: "u-1", };
      const { calls, commands, ctx, rootedRtk, seen, } = grantStub(grantedResolution, { principal, },);
      const result = await commands.rtk(["status", "--short",], ctx,);

      expect(result.systemMessage,).toContain("ok output",);
      expect(seen.grantCalls,).toBe(1,);
      expect(seen.userIds,).toEqual(["u-1",],);
      expect(seen.refs,).toEqual(["agent-1",],);
      expect(seen.principal?.agentWorktree,).toBe(resolve(process.cwd(), "tree", "agent-1",),);
      expect(seen.root,).toBe(resolvedRoot,);
      expect(calls,).toHaveLength(1,);
      expect(calls[0]?.tool,).toBe(rootedRtk,);
    }
  });

  test("userId falls back to the server-derived ctx value", async () => {
    const principal: RepoAccessPrincipal = { kind: principalKind("user",), userId: null, };
    const { commands, ctx, seen, } = grantStub(grantedResolution, { principal, },);
    const result = await commands.rtk(["status",], ctx,);

    expect(result.systemMessage,).toContain("ok output",);
    expect(seen.userIds,).toEqual(["ctx-user-1",],);
  });

  test("missing grants, expired/revoked rows and mismatched refs run no tool", async () => {
    for (
      const resolution of [
        refused("no_active_grant",),
        refused("worktree_mismatch",),
        refused("worktree_ref_invalid",),
      ]
    ) {
      const { calls, commands, ctx, seen, } = grantStub(resolution,);
      const result = await commands.rtk(["status",], ctx,);

      expect(result.systemMessage,).toContain("**Worktree refused:** worktree_denied",);
      expect(calls,).toEqual([],);
      expect(seen.root,).toBeUndefined();
    }
  });

  test("a deps-only internal-service principal never reads a grant", async () => {
    const service: RepoAccessPrincipal = { kind: principalKind("internal-service",), userId: null, };
    const { calls, commands, ctx, seen, } = grantStub(grantedResolution, {
      principal: service,
      omitPrincipal: true,
    },);

    const result = await commands.rtk(["status",], ctx,);

    expect(result.systemMessage,).toContain("**Worktree refused:** worktree_denied",);
    expect(seen.grantCalls,).toBe(0,);
    expect(calls,).toEqual([],);
  });

  test("an assigned user skips the grant lookup entirely", async () => {
    const { calls, commands, ctx, seen, } = grantStub(grantedResolution, { principal: assignedPrincipal, },);
    const result = await commands.rtk(["status",], ctx,);

    expect(result.systemMessage,).toContain("ok output",);
    expect(seen.grantCalls,).toBe(0,);
    expect(calls,).toHaveLength(1,);
  });

  test("no flag reads neither the grant store nor the DB", async () => {
    const { commands, ctx, seen, } = grantStub(grantedResolution,);
    const result = await commands.rtk(["status",], { ...ctx, namedArgs: undefined, },);

    expect(result.systemMessage,).toContain("ok output",);
    expect(seen.grantCalls,).toBe(0,);
    expect(seen.root,).toBeUndefined();
  });

  test("a user principal without ctx.db is refused before any grant read", async () => {
    const { calls, commands, ctx, seen, } = grantStub(grantedResolution, { noDb: true, },);
    const result = await commands.rtk(["status",], ctx,);

    expect(result.systemMessage,).toContain("**Worktree refused:** worktree_denied",);
    expect(seen.grantCalls,).toBe(0,);
    expect(calls,).toEqual([],);
  });

  describe("MCP tools through the assistant external-tools path", () => {
    const config: McpConfig = {
      enabled: true,
      servers: { files: { transport: "http", url: "http://127.0.0.1:1/mcp", allowlist: ["read_file",], }, },
    };

    const tool: ToolDefinition = {
      name: "files__read_file",
      description: "read a remote file",
      parameters: { type: "object", properties: { path: { type: "string", }, }, },
      handler: () => Promise.resolve({ content: "remote body", },),
    };

    const ctx = { chatId: "chat-mcp", userRole: "owner", };

    test("/tools lists and expands a configured MCP tool", async () => {
      const commands = createExternalToolCommands({ enabled: () => true, mcpConfig: config, mcpTools: [tool,], },);
      const listed = await commands.tools([], ctx as Parameters<typeof commands.tools>[1],);
      expect(listed.systemMessage ?? "",).toContain("files__read_file",);
      const expanded = await commands.tools(["files__read_file",], ctx as Parameters<typeof commands.tools>[1],);
      expect(expanded.systemMessage ?? "",).toContain("parameters",);
    });

    test("/mcp forwards JSON args through the shared executor", async () => {
      const calls: CallRecord[] = [];
      const commands = createExternalToolCommands({
        enabled: () => true,
        mcpConfig: config,
        mcpTools: [tool,],
        execute: async (def, params,) => {
          calls.push({ name: def.name, params, },);
          return { content: "remote body", };
        },
      },);

      const result = await commands.mcp(
        ["files__read_file", '{"path":"note.txt"}',],
        ctx as Parameters<typeof commands.mcp>[1],
      );

      expect(result.handled,).toBe(true,);
      expect(result.untrusted,).toBe(true,);
      expect(result.systemMessage ?? "",).toContain("remote body",);
      expect(calls,).toEqual([{ name: "files__read_file", params: { path: "note.txt", }, },],);
    });

    test("/mcp fails closed on bad JSON, unknown names and the disabled flag", async () => {
      const calls: CallRecord[] = [];
      const execute = async (def: ToolDefinition, params: Record<string, unknown>,) => {
        calls.push({ name: def.name, params, },);
        return { content: "should not run", };
      };

      const commands = createExternalToolCommands({
        enabled: () => true,
        mcpConfig: config,
        mcpTools: [tool,],
        execute,
      },);

      const badJson = await commands.mcp(["files__read_file", "{oops",], ctx as Parameters<typeof commands.mcp>[1],);
      const wrongShape = await commands.mcp(["files__read_file", "[]",], ctx as Parameters<typeof commands.mcp>[1],);
      const unknown = await commands.mcp(["nope__x", "{}",], ctx as Parameters<typeof commands.mcp>[1],);
      const disabled = createExternalToolCommands({
        enabled: () => false,
        mcpConfig: config,
        mcpTools: [tool,],
        execute,
      },);

      const blocked = await disabled.mcp(["files__read_file", "{}",], ctx as Parameters<typeof commands.mcp>[1],);
      expect(badJson.systemMessage ?? "",).toContain("Invalid JSON",);
      expect(wrongShape.systemMessage ?? "",).toContain("JSON object",);
      expect(unknown.systemMessage ?? "",).toContain("Unknown MCP tool",);
      expect(blocked.systemMessage ?? "",).toContain("LOOP_LORE_EXTERNAL_TOOLS",);
      expect(calls,).toEqual([],);
    });
  });
});

/** Run one /ctx call through the rooted worktree path with the given caller identity. */
function gatedCommands() {
  const calls: WorktreeCall[] = [];
  const commands = createExternalToolCommands({
    enabled: () => true,
    execute: async (tool, params,) => {
      calls.push({ tool, params, },);
      return { content: "ok output", };
    },
    resolveWorktree: async () => okResolution,
    toolsForRoot: () => [stubTool(RTK_RUN,), stubTool(CTX_CALL,),],
  },);

  const run = async (
    argv: readonly string[],
    identity: { roleInChat?: ChatParticipantRole; userRole?: string | null },
  ): Promise<CommandResult> =>
    commands.ctx(
      [...argv, "--worktree", "agent-1",],
      {
        chatId: "chat-1",
        namedArgs: { worktree: "agent-1", },
        positionalArgs: [...argv,],
        principal: assignedPrincipal,
        roleInChat: identity.roleInChat,
        userRole: identity.userRole,
      } as Parameters<typeof commands.ctx>[1],
    );

  return { calls, run, commands, };
}

describe("HR-7 /ctx worktree and ctx_patch gating", () => {
  test("non-worktree session lists no ctx tools and refuses a direct ctx call", async () => {
    const { calls, commands, } = gatedCommands();
    const listed = await commands.tools(
      [],
      { chatId: "chat-1", userRole: "admin", } as Parameters<
        typeof commands.tools
      >[1],
    );

    expect(listed.systemMessage ?? "",).not.toContain("ctx_call",);

    const deniedPatch = await commands.ctx(
      ["ctx_patch", '{"path":"x"}',],
      { chatId: "chat-1", } as Parameters<
        typeof commands.ctx
      >[1],
    );

    const deniedRead = await commands.ctx(
      ["ctx_read", '{"path":"x"}',],
      { chatId: "chat-1", } as Parameters<
        typeof commands.ctx
      >[1],
    );

    expect(deniedPatch.systemMessage ?? "",).toContain("**Worktree refused:** worktree_denied",);
    expect(deniedRead.systemMessage ?? "",).toContain("**Worktree refused:** worktree_denied",);
    expect(calls,).toEqual([],);
  });

  test("worktree session below Member: ctx_patch refused, read tools still work", async () => {
    const { calls, run, } = gatedCommands();
    const denied = await run(["ctx_patch", '{"path":"x"}',], {
      roleInChat: ChatParticipantRole.Observer,
      userRole: "admin",
    },);

    expect(denied.systemMessage ?? "",).toContain("**Worktree refused:** role_denied",);
    expect(calls,).toEqual([],);

    const read = await run(["ctx_tree", '{"path":"."}',], {
      roleInChat: ChatParticipantRole.Observer,
      userRole: "admin",
    },);

    expect(read.systemMessage ?? "",).toContain("ok output",);
    expect(calls,).toHaveLength(1,);
  });

  test("Member without the admin.worktree grant is refused with permission_denied", async () => {
    const { calls, run, } = gatedCommands();
    const denied = await run(["ctx_patch", '{"path":"x"}',], {
      roleInChat: ChatParticipantRole.Member,
      userRole: "user",
    },);

    expect(denied.systemMessage ?? "",).toContain("**Worktree refused:** permission_denied",);
    expect(calls,).toEqual([],);
  });

  test("Member with the grant executes ctx_patch through the rooted tool", async () => {
    const { calls, run, } = gatedCommands();
    const ok = await run(["ctx_patch", '{"path":"x"}',], {
      roleInChat: ChatParticipantRole.Member,
      userRole: "admin",
    },);

    expect(ok.systemMessage ?? "",).toContain("ok output",);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.params,).toEqual({ tool: "ctx_patch", args: { path: "x", }, },);
  });

  test("rooted /ctx uses the real registry filter: member+grant executes, others denied", async () => {
    const calls: WorktreeCall[] = [];
    const commands = createExternalToolCommands({
      enabled: () => true,
      execute: async (tool, params,) => {
        calls.push({ tool, params, },);
        return { content: "ok output", };
      },
      resolveWorktree: async () => okResolution,
    },);

    const invoke = (
      argv: readonly string[],
      identity: { roleInChat?: ChatParticipantRole; userRole?: string | null },
    ) =>
      commands.ctx(
        [...argv, "--worktree", "agent-1",],
        {
          chatId: "chat-1",
          namedArgs: { worktree: "agent-1", },
          positionalArgs: [...argv,],
          principal: assignedPrincipal,
          roleInChat: identity.roleInChat,
          userRole: identity.userRole,
        } as Parameters<typeof commands.ctx>[1],
      );

    const observer = await invoke(["ctx_tree", '{"path":"."}',], {
      roleInChat: ChatParticipantRole.Observer,
      userRole: "admin",
    },);

    expect(observer.systemMessage ?? "",).toContain("worktree tools unavailable",);

    const ungranted = await invoke(["ctx_patch", '{"path":"x"}',], {
      roleInChat: ChatParticipantRole.Member,
      userRole: "user",
    },);

    // The write tool is role-visible to a member; the grant is enforced by the tool itself.
    expect(ungranted.systemMessage ?? "",).toContain("requires the admin.worktree grant",);

    const granted = await invoke(["ctx_patch", '{"path":"x"}',], {
      roleInChat: ChatParticipantRole.Member,
      userRole: "admin",
    },);

    expect(granted.systemMessage ?? "",).toContain("ok output",);
    expect(calls,).toHaveLength(1,);
  });

  test("disabled flag still fails closed for /ctx without executing", async () => {
    const calls: WorktreeCall[] = [];
    const commands = createExternalToolCommands({
      enabled: () => false,
      execute: async (tool, params,) => {
        calls.push({ tool, params, },);
        return { content: "should not run", };
      },
    },);

    const result = await commands.ctx(
      ["ctx_tree", "{}",],
      { chatId: "chat-1", } as Parameters<
        typeof commands.ctx
      >[1],
    );

    expect(result.systemMessage ?? "",).toContain("LOOP_LORE_EXTERNAL_TOOLS",);
    expect(calls,).toEqual([],);
  });

  test("D5 option A: /ctx gated, ctx_patch needs role+grant, plain /rtk principal-less", async () => {
    const seen: { readonly tool: ToolDefinition; readonly ctx?: ToolExecutionContext }[] = [];
    const commands = createExternalToolCommands({
      enabled: () => true,
      execute: async (tool, _params, ctx,) => {
        seen.push({ tool, ctx, },);
        return { content: "ok output", };
      },
      resolveWorktree: async () => okResolution,
      toolsForRoot: () => [stubTool(RTK_RUN,), stubTool(CTX_CALL,),],
    },);

    const rootedPatch = (roleInChat: ChatParticipantRole, userRole: string,) =>
      commands.ctx(
        ["ctx_patch", "{}", "--worktree", "agent-1",],
        {
          chatId: "chat-1",
          namedArgs: { worktree: "agent-1", },
          positionalArgs: ["ctx_patch", "{}",],
          principal: assignedPrincipal,
          roleInChat,
          userRole,
        } as Parameters<typeof commands.ctx>[1],
      );

    const unrooted = await commands.ctx(["ctx_read", "{}",], { chatId: "chat-1", },);
    expect(unrooted.systemMessage ?? "",).toContain("**Worktree refused:** worktree_denied",);

    const roleDenied = await rootedPatch(ChatParticipantRole.Observer, "admin",);
    expect(roleDenied.systemMessage ?? "",).toContain("**Worktree refused:** role_denied",);

    const grantDenied = await rootedPatch(ChatParticipantRole.Member, "user",);
    expect(grantDenied.systemMessage ?? "",).toContain("**Worktree refused:** permission_denied",);

    // No principal/scope on plain calls: attaching one would hit root_required.
    const plain = await commands.rtk(["status",], { chatId: "chat-1", db: throwingDb, },);
    expect(plain.systemMessage ?? "",).toContain("ok output",);
    expect(seen,).toHaveLength(1,);
    expect(seen[0]?.tool.name,).toBe(RTK_RUN,);
    expect(seen[0]?.ctx?.principal,).toBeUndefined();
    expect(seen[0]?.ctx?.scope,).toBeUndefined();
  });

  test("production rooted filter: Member reaches ctx_call, guest/observer are refused", async () => {
    const run = async (roleInChat?: ChatParticipantRole,) => {
      const calls: WorktreeCall[] = [];
      const commands = createExternalToolCommands({
        enabled: () => true,
        execute: async (tool, params,) => {
          calls.push({ tool, params, },);
          return { content: "ok output", };
        },
        resolveWorktree: async () => okResolution,
      },);

      const result = await commands.ctx(
        ["ctx_read", "{oops", "--worktree", "agent-1",],
        {
          chatId: "chat-1",
          namedArgs: { worktree: "agent-1", },
          positionalArgs: ["ctx_read", "{oops",],
          principal: assignedPrincipal,
          roleInChat,
        } as Parameters<typeof commands.ctx>[1],
      );

      return { calls, result, };
    };

    const member = await run(ChatParticipantRole.Member,);
    expect(member.result.systemMessage ?? "",).toContain("Invalid JSON",);
    expect(member.calls,).toEqual([],);

    for (const role of [ChatParticipantRole.Guest, ChatParticipantRole.Observer, undefined,]) {
      const denied = await run(role,);
      expect(denied.result.systemMessage ?? "",).toContain("worktree tools unavailable",);
      expect(denied.calls,).toEqual([],);
    }
  });
});

describe("rooted worktree tool role gate (production filter path)", () => {
  /** Commands with no toolsForRoot seam: the rooted leg uses the real
   *  toolsForWorktree filter, exactly like production. */
  function productionCommands(execute: (tool: ToolDefinition,) => void,) {
    return createExternalToolCommands({
      enabled: () => true,
      execute: async (tool,) => {
        execute(tool,);
        return { content: "ok output", };
      },
      principal: assignedPrincipal,
      resolveWorktree: async () => okResolution,
    },);
  }

  const rootedCall = (commands: ReturnType<typeof createExternalToolCommands>, roleInChat: ChatParticipantRole,) =>
    commands.ctx(
      ["ctx_tree", '{"path":"."}', "--worktree", "agent-1",],
      {
        chatId: "chat-1",
        namedArgs: { worktree: "agent-1", },
        positionalArgs: ["ctx_tree", '{"path":"."}',],
        principal: assignedPrincipal,
        roleInChat,
      } as Parameters<typeof commands.ctx>[1],
    );

  test("a member's rooted /ctx resolves ctx_call through the default filter", async () => {
    const executed: { tool?: ToolDefinition }[] = [];
    const commands = productionCommands((tool,) => {
      executed.push({ tool, },);
    },);

    const result = await rootedCall(commands, ChatParticipantRole.Member,);
    expect(result.systemMessage ?? "",).toContain("ok output",);
    expect(executed,).toHaveLength(1,);
    expect(executed[0]?.tool?.name,).toBe(CTX_CALL,);
  });

  test("allowWrite admits other write tools but /ctx can only execute the lean-ctx set", async () => {
    const executed: { tool?: ToolDefinition }[] = [];
    const commands = productionCommands((tool,) => {
      executed.push({ tool, },);
    },);

    const args = ['{"argv":["lean-ctx","call"]}',];
    const result = await commands.ctx(
      ["sandbox_run", ...args, "--worktree", "agent-1",],
      {
        chatId: "chat-1",
        namedArgs: { worktree: "agent-1", },
        positionalArgs: ["sandbox_run", ...args,],
        principal: assignedPrincipal,
        roleInChat: ChatParticipantRole.Owner,
        userRole: "admin",
      } as Parameters<typeof commands.ctx>[1],
    );

    // The rooted set contains sandbox_run (member+ + allowWrite), but the
    // /ctx leg extracts only ctx_call; the ctx_call handler rejects any
    // out-of-set tool name.
    expect(result.systemMessage ?? "",).toContain("ok output",);
    expect(executed,).toHaveLength(1,);
    expect(executed[0]?.tool?.name,).toBe(CTX_CALL,);

    const dispatched = await executed[0]!.tool!.handler!({ tool: "sandbox_run", args: {}, },);
    expect(dispatched.isError,).toBe(true,);
    expect(dispatched.content,).toContain("sandbox_run",);
  });

  test("a guest is refused: write-capable ctx_call is below the minRole gate", async () => {
    const executed: { tool?: ToolDefinition }[] = [];
    const commands = productionCommands((tool,) => {
      executed.push({ tool, },);
    },);

    const result = await rootedCall(commands, ChatParticipantRole.Guest,);
    expect(result.systemMessage ?? "",).toContain(
      "**Worktree refused:** worktree_denied: worktree tools unavailable",
    );

    expect(executed,).toHaveLength(0,);
  });

  test("the unrooted path keeps the read-only default tools", async () => {
    const executed: { tool?: ToolDefinition }[] = [];
    const defaultRtk = stubTool(RTK_RUN,);
    const commands = createExternalToolCommands({
      enabled: () => true,
      rtkTool: defaultRtk,
      execute: async (tool,) => {
        executed.push({ tool, },);
        return { content: "ok output", };
      },
    },);

    const result = await commands.rtk(["status",], {
      chatId: "chat-1",
      positionalArgs: ["status",],
      principal: assignedPrincipal,
      roleInChat: ChatParticipantRole.Guest,
    },);

    expect(result.systemMessage ?? "",).toContain("ok output",);
    expect(executed,).toHaveLength(1,);
    expect(executed[0]?.tool,).toBe(defaultRtk,);
  });
});

/** Rooted /ctx path WITHOUT the toolsForRoot seam: exercises the real registry filter. */
function realRootedCommands() {
  const calls: WorktreeCall[] = [];
  const commands = createExternalToolCommands({
    enabled: () => true,
    execute: async (tool, params,) => {
      calls.push({ tool, params, },);
      return { content: "ok output", };
    },
    resolveWorktree: async () => okResolution,
  },);

  // Malformed JSON stops after tool selection, before any real lean-ctx spawn.
  const run = async (
    identity: { roleInChat?: ChatParticipantRole; userRole?: string | null },
  ): Promise<CommandResult> =>
    commands.ctx(
      ["ctx_tree", "{oops", "--worktree", "agent-1",],
      {
        chatId: "chat-1",
        namedArgs: { worktree: "agent-1", },
        positionalArgs: ["ctx_tree", "{oops",],
        principal: assignedPrincipal,
        roleInChat: identity.roleInChat,
        userRole: identity.userRole,
      } as Parameters<typeof commands.ctx>[1],
    );

  return { calls, run, };
}

describe("rooted tool visibility (real toolsForWorktree filter)", () => {
  test("guest and observer never receive the write-capable ctx tool", async () => {
    for (
      const identity of [
        {},
        { roleInChat: ChatParticipantRole.Observer, userRole: "admin", },
      ]
    ) {
      const { calls, run, } = realRootedCommands();
      const result = await run(identity,);
      expect(result.systemMessage ?? "",).toContain(
        "**Worktree refused:** worktree_denied: worktree tools unavailable",
      );

      expect(calls,).toEqual([],);
    }
  });

  test("an ungranted member receives the tool; the grant is enforced at execution", async () => {
    const { calls, run, } = realRootedCommands();
    const result = await run({ roleInChat: ChatParticipantRole.Member, userRole: "user", },);
    // Tool was selected (no worktree_denied) and stopped at JSON parsing.
    expect(result.systemMessage ?? "",).toContain("Invalid JSON args for /ctx.",);
    expect(calls,).toEqual([],);
  });

  test("member with the admin.worktree grant reaches the rooted ctx tool", async () => {
    const { calls, run, } = realRootedCommands();
    const result = await run({ roleInChat: ChatParticipantRole.Member, userRole: "admin", },);
    // Tool was selected (no worktree_denied) and stopped at JSON parsing.
    expect(result.systemMessage ?? "",).toContain("Invalid JSON args for /ctx.",);
    expect(calls,).toEqual([],);
  });
});
