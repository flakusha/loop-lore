// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the tool metadata registry (tool-registry.ts): role/task-type
 * filtering, catalog-vs-schema loading, and the read-only subagent subset.
 * Pure functions — no timers, no env, no DB. The createExternalToolCommands
 * `tools` handler (the discover_tools chat surface) is exercised with
 * injected deps so nothing reads the process env.
 */
import { describe, expect, test, } from "bun:test";
import { DISCOVER_SKILLS, SKILLS, } from "../agents/skills/tool";
import { createExternalToolCommands, } from "../assistant/commands/external-tools";
import type { McpConfig, } from "../config/schema";
import { ChatParticipantRole, } from "../db/enums-core/actors";
import { MAX_MCP_TOOLS, } from "../integrations/mcp/client";
import type { ToolDefinition, } from "../plugins/types";
import { ASK_USER, } from "./ask-user-tool";
import { AST_GREP_SEARCH, } from "./ast-grep-tools";
import type { ExternalProcess, ExternalSpawnOptions, } from "./external-tools";
import { CTX_CALL, RTK_RUN, } from "./external-tools";
import {
  capabilityName,
  catalogLines,
  filterRegistry,
  mcpRegistryEntries,
  mcpToolDefinitions,
  registryEntryFor,
  roleRank,
  schemaFor,
  structureFirstRefusal,
  subagentSubset,
  TOOL_REGISTRY,
  type ToolRegistryEntry,
  toolsForWorktree,
} from "./tool-registry";
import { WEB_SEARCH, } from "./web-tools";

describe("tool registry filtering", () => {
  test("every registry entry carries the full metadata contract", () => {
    for (const entry of TOOL_REGISTRY) {
      expect(Object.keys(entry,).sort(),).toEqual([
        "cost",
        "discoveryOnly",
        "domain",
        "minRole",
        "name",
        "requiresExternalTools",
        "sideEffects",
        "vendor",
      ],);
    }
  });

  test("role filter hides tools above the caller's rank", () => {
    const names = (role: string | null,) => filterRegistry({ role, allowWrite: true, },).map((e,) => e.name);
    expect(names("owner",).length,).toBe(TOOL_REGISTRY.length,);
    expect(names("member",).length,).toBe(TOOL_REGISTRY.length,);
    // Write tools declare minRole member: a guest is denied them even with
    // an explicit allowWrite grant; read-only entries stay guest-visible.
    expect(names("guest",),).toEqual([
      "rtk_run",
      "web_search",
      "ast_grep_search",
      "skills",
      "discover_skills",
      "ask_user",
    ],);

    expect(names("guest",),).not.toContain("memory_recall",);
    expect(names("guest",),).not.toContain("memory_remember",);
    expect(names("guest",),).not.toContain("ctx_call",);
    expect(names(null,),).toEqual(names("guest",),);
  });

  test("task-type filter matches the entry domain", () => {
    const names = (taskType?: string,) =>
      filterRegistry({ role: "member", taskType, allowWrite: true, },).map((e,) => e.name);

    expect(names("source-code",),).toEqual(["rtk_run", "ctx_call",],);
    expect(names("web-search",),).toEqual(["web_search",],);
    expect(names("sandbox",),).toEqual(["sandbox_run",],);
    expect(names("music",),).toEqual([],);
  });

  test("write tools are excluded unless explicitly granted", () => {
    const readOnly = filterRegistry({ role: "owner", },).map((e,) => e.name);
    const withWrite = filterRegistry({ role: "owner", allowWrite: true, },).map((e,) => e.name);
    expect(withWrite.length,).toBeGreaterThan(readOnly.length,);
    expect(readOnly,).not.toContain("ctx_call",);
    expect(withWrite,).toContain("ctx_call",);
    expect(readOnly,).not.toContain("sandbox_run",);
    expect(withWrite,).toContain("sandbox_run",);
    expect(readOnly,).not.toContain("ast_grep_rewrite",);
    expect(withWrite,).toContain("ast_grep_rewrite",);
  });

  test("unknown roles rank lowest, not highest", () => {
    const unknown = filterRegistry({ role: "wizard", allowWrite: true, },);
    const guest = filterRegistry({ role: "guest", allowWrite: true, },);
    expect(unknown.map((e,) => e.name),).toEqual(guest.map((e,) => e.name),);
  });
});

describe("catalog vs schema loading", () => {
  test("catalog lines carry names and domains but no schemas", () => {
    const lines = catalogLines(TOOL_REGISTRY,);
    expect(lines.length,).toBe(TOOL_REGISTRY.length,);
    for (const line of lines) {
      expect(line,).not.toContain("{",);
      expect(line,).not.toContain("parameters",);
      expect(line,).toMatch(/ — /,);
    }
  });

  test("schemaFor returns the full schema only for a selected tool", () => {
    const schema = schemaFor("rtk_run",);
    expect(schema,).toBeDefined();
    expect(schema!.name,).toBe("rtk_run",);
    expect(typeof schema!.description,).toBe("string",);
    expect(schema!.parameters,).toBeTypeOf("object",);
    expect(schemaFor("no-such-tool",),).toBeUndefined();
  });

  test("skills is a native deferred catalog row, not an external binary", () => {
    const entry = registryEntryFor(SKILLS,);
    expect(entry,).toBeDefined();
    expect(entry!.domain,).toBe("skills",);
    expect(entry!.requiresExternalTools,).toBe(false,);
    expect(entry!.sideEffects,).toBe("none",);
    expect(entry!.vendor,).toBeNull();
    const schema = schemaFor(SKILLS,);
    expect(schema?.name,).toBe(SKILLS,);
    expect(schema?.description,).toContain("Deferred skills catalog",);
  });

  test("discover_skills is a names-only skills row", () => {
    const entry = registryEntryFor(DISCOVER_SKILLS,);
    expect(entry?.domain,).toBe("skills",);
    expect(entry?.requiresExternalTools,).toBe(false,);
    expect(entry?.sideEffects,).toBe("none",);
    expect(schemaFor(DISCOVER_SKILLS,)?.name,).toBe(DISCOVER_SKILLS,);
  });
});

describe("subagent subset inheritance", () => {
  test("the default subset is read-only", () => {
    const subset = subagentSubset();
    expect(subset.length,).toBeGreaterThan(0,);
    for (const entry of subset) {
      expect(entry.sideEffects,).toBe("none",);
    }

    expect(subset.map((e,) => e.name),).not.toContain("ctx_call",);
    expect(subset.map((e,) => e.name),).not.toContain("sandbox_run",);
    expect(subset.map((e,) => e.name),).toContain("ast_grep_search",);
    expect(subset.map((e,) => e.name),).not.toContain("ast_grep_rewrite",);
  });

  test("an explicit write grant widens the subset to the full registry", () => {
    expect(subagentSubset(true,).length,).toBe(TOOL_REGISTRY.length,);
    expect(subagentSubset(true,).map((e,) => e.name),).toContain("sandbox_run",);
    expect(subagentSubset(true,).map((e,) => e.name),).toContain("ast_grep_rewrite",);
  });
});

describe("worktree tool factory", () => {
  function fakeSpawn() {
    let last: ExternalSpawnOptions | undefined;
    const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
      last = opts;
      return {
        stdout: new ReadableStream<Uint8Array>({
          start(controller,) {
            controller.enqueue(new TextEncoder().encode("ok",),);
            controller.close();
          },
        },),
        stderr: new ReadableStream<Uint8Array>({
          start(controller,) {
            controller.close();
          },
        },),
        exited: Promise.resolve(0,),
        kill: () => {},
      };
    };

    return { spawn, calls: () => last, };
  }

  test("every worktree tool spawns at the resolved root", async () => {
    const root = "/srv/worktree";
    const fake = fakeSpawn();
    const seen: string[] = [];
    const tools = toolsForWorktree(root, {
      spawn: fake.spawn,
      caller: (call,) => {
        seen.push(call.cwd ?? "",);
        return Promise.resolve("ok",);
      },
      server: { transport: "stdio", command: "/nonexistent", allowlist: ["web_search",], },
    }, { role: "member", },);

    expect(tools.map((tool,) => tool.name),).toEqual([
      "rtk_run",
      "ctx_call",
      "web_search",
      "sandbox_run",
      "ast_grep_search",
      "ast_grep_rewrite",
      "skills",
      "discover_skills",
      "memory_recall",
      "memory_remember",
      "job_update",
      "ask_user",
      "projects_list",
      "project_worktrees",
    ],);

    await tools[0]!.handler({ argv: ["status",], },);
    expect(fake.calls()?.cwd,).toBe(root,);
    await tools[1]!.handler({ tool: "ctx_tree", args: {}, },);
    expect(fake.calls()?.cwd,).toBe(root,);
    await tools[2]!.handler({ query: "x", },);
    expect(seen,).toEqual([root,],);
    await tools[3]!.handler({ code: "1+1", },);
    expect(fake.calls()?.cwd,).toBe(root,);
    await tools[4]!.handler({ pattern: "x", },);
    expect(fake.calls()?.cwd,).toBe(root,);
  });

  test("includes ast_grep_rewrite only for a write-capable role", () => {
    const root = "/srv/worktree";
    const fake = fakeSpawn();
    const readOnly = toolsForWorktree(root, { spawn: fake.spawn, },);
    const withWrite = toolsForWorktree(root, { spawn: fake.spawn, }, { role: "member", },);

    expect(readOnly.map((tool,) => tool.name),).not.toContain("ast_grep_rewrite",);
    expect(withWrite.map((tool,) => tool.name),).toEqual([
      "rtk_run",
      "ctx_call",
      "web_search",
      "sandbox_run",
      "ast_grep_search",
      "ast_grep_rewrite",
      "skills",
      "discover_skills",
      "memory_recall",
      "memory_remember",
      "job_update",
      "ask_user",
      "projects_list",
      "project_worktrees",
    ],);
  });

  test("defaults to read-only: write tools need an explicit grant", () => {
    const names = toolsForWorktree("/srv/worktree", {},).map((tool,) => tool.name);
    expect(names,).toEqual([RTK_RUN, WEB_SEARCH, AST_GREP_SEARCH, SKILLS, DISCOVER_SKILLS, ASK_USER,],);
    expect(names,).not.toContain(CTX_CALL,);
  });

  test("role gate derives write visibility per entry: Member sees writes, lower roles never do", () => {
    const root = "/srv/worktree";
    const fake = fakeSpawn();
    const namesFor = (access: Parameters<typeof toolsForWorktree>[2],) =>
      toolsForWorktree(root, { spawn: fake.spawn, }, access,).map((tool,) => tool.name);

    const writeNames = TOOL_REGISTRY.filter((entry,) => entry.sideEffects === "write").map((entry,) => entry.name);

    for (const role of ["member", "gm", "owner",]) {
      const names = namesFor({ role, },);
      for (const name of writeNames) { expect(names,).toContain(name,); }
    }

    expect(namesFor({ role: "member", },),).toContain(CTX_CALL,);
    for (const access of [{ role: "observer", }, { role: "guest", }, {}, { role: "unknown", },]) {
      const names = namesFor(access,);
      for (const name of writeNames) { expect(names,).not.toContain(name,); }
    }
  });
});

describe("discover_tools chat surface (/tools)", () => {
  const deps = {
    enabled: () => true,
    execute: () => Promise.reject(new Error("not used by /tools",),),
  };

  const ctx = {
    chatId: "c1",
    userRole: "owner",
    // ctx tools are worktree-only (HR-7): a worktree-assigned principal makes them visible.
    principal: { kind: "user", userId: "u-1", agentWorktree: "/repo/tree/agent-1", },
  };

  test("lists the role-filtered catalog without schemas", async () => {
    const { tools, } = createExternalToolCommands(deps,);
    const result = await tools([], ctx as Parameters<typeof tools>[1],);
    expect(result.handled,).toBe(true,);
    const message = result.systemMessage ?? "";
    expect(message,).toContain("rtk_run",);
    expect(message,).toContain("ast_grep_search",);
    // worktree-assigned owner sees the write tool too
    expect(message,).toContain("ctx_call",);
    expect(message,).not.toContain("parameters",);
  });

  test("a session without a worktree assignment never sees ctx tools", async () => {
    const { tools, } = createExternalToolCommands(deps,);
    const result = await tools([], { chatId: "c1", userRole: "owner", } as Parameters<typeof tools>[1],);
    expect(result.systemMessage ?? "",).toContain("rtk_run",);
    expect(result.systemMessage ?? "",).not.toContain("ctx_call",);
  });

  test("a named selector expands exactly one full schema", async () => {
    const { tools, } = createExternalToolCommands(deps,);
    const result = await tools(["rtk_run",], ctx as Parameters<typeof tools>[1],);
    const message = result.systemMessage ?? "";
    expect(message,).toContain("rtk_run",);
    expect(message,).toContain("parameters",);
  });

  test("an unknown selector fails with the filtered names", async () => {
    const { tools, } = createExternalToolCommands(deps,);
    const result = await tools(["nope",], ctx as Parameters<typeof tools>[1],);
    expect(result.systemMessage ?? "",).toContain("Unknown tool",);
  });

  test("schema expansion is role-filtered: a tool above the rank is unknown", async () => {
    // Registry seam with an owner-only entry: a guest's selector must not
    // expand (or even name) it; the owner's catalog lists it.
    const registry = [
      ...TOOL_REGISTRY,
      {
        name: "owner_only_tool",
        domain: "source-code",
        cost: "free",
        sideEffects: "none",
        minRole: ChatParticipantRole.Owner,
        requiresExternalTools: false,
        discoveryOnly: true,
        vendor: null,
      } satisfies ToolRegistryEntry,
    ];

    const { tools, } = createExternalToolCommands({ enabled: () => true, registry, },);
    const guest = await tools(
      ["owner_only_tool",],
      { chatId: "c1", userRole: "guest", } as Parameters<typeof tools>[1],
    );

    expect(guest.systemMessage ?? "",).toContain("Unknown tool owner_only_tool",);
    const guestCatalog = await tools([], { chatId: "c1", userRole: "guest", } as Parameters<typeof tools>[1],);
    expect(guestCatalog.systemMessage ?? "",).not.toContain("owner_only_tool",);
    const ownerCatalog = await tools([], { chatId: "c1", userRole: "owner", } as Parameters<typeof tools>[1],);
    expect(ownerCatalog.systemMessage ?? "",).toContain("owner_only_tool",);
  });

  test("the catalog labels write tools so callers can tell them apart", async () => {
    const { tools, } = createExternalToolCommands(deps,);
    const result = await tools([], ctx as Parameters<typeof tools>[1],);
    const message = result.systemMessage ?? "";
    expect(message,).toContain("ctx_call — source-code (cheap, writes",);
    expect(message,).toContain("rtk_run — source-code (cheap, read-only",);
  });

  test("disabled external tools fail closed", async () => {
    const { tools, } = createExternalToolCommands({ enabled: () => false, },);
    const result = await tools([], ctx as Parameters<typeof tools>[1],);
    expect(result.systemMessage ?? "",).toContain("LOOP_LORE_EXTERNAL_TOOLS",);
  });

  test("rtk and lean-ctx are VENDOR-tier with explicit commands", () => {
    const vendored = TOOL_REGISTRY.filter((entry,) => entry.vendor !== null);
    expect(vendored.map((entry,) => entry.vendor?.command),).toEqual(["rtk", "lean-ctx", "ast-grep", "ast-grep",],);
    for (const entry of vendored) { expect(entry.vendor?.level,).toBe("VENDOR",); }
  });
});

describe("role ranking and entry lookup", () => {
  test("roleRank orders guest below owner and sinks unknowns", () => {
    expect(roleRank("guest",),).toBe(0,);
    expect(roleRank("owner",),).toBe(4,);
    expect(roleRank("owner",),).toBeGreaterThan(roleRank("member",),);
    expect(roleRank(null,),).toBe(roleRank("guest",),);
    expect(roleRank(undefined,),).toBe(roleRank("guest",),);
    expect(roleRank("nobody",),).toBe(roleRank("guest",),);
  });

  test("registryEntryFor resolves known tools and misses unknown ones", () => {
    expect(registryEntryFor("rtk_run",)?.domain,).toBe("source-code",);
    expect(registryEntryFor("ctx_call",)?.sideEffects,).toBe("write",);
    expect(registryEntryFor("nope",),).toBeUndefined();
  });
});

describe("MCP catalog discovery without connections", () => {
  const config: McpConfig = {
    enabled: true,
    servers: {
      "lean-ctx": { transport: "stdio", command: "x", allowlist: ["ctx_read",], },
      files: { transport: "http", url: "http://127.0.0.1:1/mcp", allowlist: ["read_file", "missing",], },
      off: { transport: "http", url: "http://127.0.0.1:2/mcp", enabled: false, allowlist: ["read_file",], },
    },
  };

  const tool = (name: string,): ToolDefinition => ({
    name,
    description: name,
    parameters: { type: "object", },
    handler: () => Promise.resolve({ content: name, },),
  });

  const tools = [
    tool("lean-ctx__ctx_read",),
    tool("files__read_file",),
    tool("files__missing",),
    tool("off__read_file",),
    tool("unconfigured__tool",),
  ];

  test("advertises only bridge-registered allowlisted tools, never native namespaces", () => {
    const rows = mcpRegistryEntries({ config, tools, },);
    expect(rows.map((row,) => row.name),).toEqual(["files__read_file", "files__missing",],);
    for (const row of rows) {
      expect(row.domain,).toBe("mcp",);
      expect(row.sideEffects,).toBe("write",);
      expect(row.requiresExternalTools,).toBe(true,);
    }

    expect(rows.length,).toBeLessThanOrEqual(MAX_MCP_TOOLS,);
  });

  test("unconfigured MCP yields nothing without touching a transport", () => {
    const empty: McpConfig = { enabled: false, servers: {}, };
    expect(mcpRegistryEntries({ config: empty, tools, },),).toEqual([],);
    expect(mcpToolDefinitions({ config: empty, tools, },),).toEqual([],);
  });

  test("callable definitions match advertised rows and schemas expand on demand", () => {
    const defs = mcpToolDefinitions({ config, tools, },);
    expect(defs.map((def,) => def.name),).toEqual(["files__read_file", "files__missing",],);
    const rows = mcpRegistryEntries({ config, tools, },);
    const schemas = Object.fromEntries(defs.map((def,) => [def.name, def,]),);
    expect(schemaFor("files__read_file", rows, schemas,)?.name,).toBe("files__read_file",);
    expect(schemaFor("off__read_file", rows, schemas,),).toBeUndefined();
  });
});

describe("structure-first gating", () => {
  test("capability names unwrap ctx and rtk subcommands", () => {
    expect(capabilityName("ctx_call", { tool: "ctx_read", args: {}, },),).toBe("ctx_read",);
    expect(capabilityName("rtk_run", { argv: ["tree", ".",], },),).toBe("rtk_tree",);
    expect(capabilityName("web_search", {},),).toBe("web_search",);
    // A bundled tool with no subcommand stays itself: never classified as a read.
    expect(capabilityName("ctx_call", {},),).toBe("ctx_call",);
  });

  test("content reads are refused until structure is discovered", () => {
    expect(structureFirstRefusal("ctx_read", [],),).toContain("Structure discovery first",);
    expect(structureFirstRefusal("rtk_read", ["ctx_glob",],),).toBeUndefined();
    expect(structureFirstRefusal("ctx_search", ["rtk_ls",],),).toBeUndefined();
    // Structure discovery and unrelated capabilities are never blocked.
    expect(structureFirstRefusal("ctx_tree", [],),).toBeUndefined();
    expect(structureFirstRefusal("web_search", [],),).toBeUndefined();
  });
});
