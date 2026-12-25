// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeEach, describe, expect, test, } from "bun:test";
import { ChatParticipantRole, } from "../../db/enums-core/actors";
import { EXTERNAL_TOOLS_ENV, } from "../../harness/external-tools";
import { TOOL_REGISTRY, type ToolRegistryEntry, } from "../../harness/tool-registry";
import { registry, } from "../../plugins/registry";
import type { LoadedPlugin, ToolDefinition, } from "../../plugins/types";
import { gatePluginToolsByRole, } from "./tool-gate";

const ORIGINAL_FLAG = process.env[EXTERNAL_TOOLS_ENV];

function tool(name: string,): ToolDefinition {
  return {
    name,
    description: `${name} test tool`,
    parameters: { type: "object", properties: {}, },
    handler: async () => ({ content: name, }),
  };
}

const plugin: LoadedPlugin = {
  manifest: { name: "tool-gate-test", version: "1.0.0", description: "test", author: "test", },
  origin: "core",
  directory: "/tmp/plugins/tool-gate-test",
};

function setFlag(enabled: boolean,): void {
  if (enabled) { process.env[EXTERNAL_TOOLS_ENV] = "1"; }
  else { delete process.env[EXTERNAL_TOOLS_ENV]; }
}

function seed(): void {
  registry.unregisterAll();
  registry.register(plugin,);
  registry.addTools("tool-gate-test", [
    tool("rtk_run",),
    tool("ctx_call",),
    tool("ordinary",),
    tool("ast_grep_search",),
    tool("ast_grep_rewrite",),
  ],);
}

beforeEach(() => {
  seed();
},);

afterAll(() => {
  registry.unregisterAll();
  if (ORIGINAL_FLAG === undefined) { delete process.env[EXTERNAL_TOOLS_ENV]; }
  else { process.env[EXTERNAL_TOOLS_ENV] = ORIGINAL_FLAG; }
},);

describe("external tools in gatePluginToolsByRole", () => {
  test("unassigned persona keeps ordinary tools but no registry row, flag off", () => {
    // Metadata, not the flag: rtk_run/ctx_call are `requiresExternalTools` rows,
    // so an unassigned persona never receives them (production does not even
    // register them with the flag off — this pins the gate itself).
    setFlag(false,);
    expect(gatePluginToolsByRole(null,).map((t,) => t.name),).toEqual(["ordinary",],);
  });

  test("unassigned persona loses external tools when the flag is on", () => {
    setFlag(true,);
    expect(gatePluginToolsByRole(null,).map((t,) => t.name),).toEqual(["ordinary",],);
  });

  test("explicit agent role still receives the tools it names", () => {
    setFlag(true,);
    registry.addAgentRoles("tool-gate-test", [{
      id: "dev-assistant",
      name: "Dev assistant",
      description: "explicitly allowed external tools",
      systemPrompt: "",
      tools: ["rtk_run", "ordinary",],
    },],);

    expect(gatePluginToolsByRole("dev-assistant",).map((t,) => t.name),).toEqual(["rtk_run", "ordinary",],);
  });

  test("an assigned role loses an external tool when the operator flag is off", () => {
    setFlag(false,);
    registry.addAgentRoles("tool-gate-test", [{
      id: "dev-assistant",
      name: "Dev assistant",
      description: "explicitly allowed external tools",
      systemPrompt: "",
      tools: ["rtk_run", "ordinary",],
    },],);

    expect(gatePluginToolsByRole("dev-assistant",).map((t,) => t.name),).toEqual(["ordinary",],);
  });

  test("rewrite is granted only by exact role.tools membership", () => {
    setFlag(true,);
    registry.addAgentRoles("tool-gate-test", [{
      id: "search-only",
      name: "Search only",
      description: "search without rewrite",
      systemPrompt: "",
      tools: ["ast_grep_search",],
    },],);

    expect(gatePluginToolsByRole("search-only",).map((t,) => t.name),).toEqual(["ast_grep_search",],);

    registry.addAgentRoles("tool-gate-test", [{
      id: "rewrite-granted",
      name: "Rewrite granted",
      description: "explicit write grant",
      systemPrompt: "",
      tools: ["ast_grep_rewrite",],
    },],);

    // ast_grep_rewrite is member-gated: a guest participant is denied even
    // when the role names it; a member participant is granted.
    expect(gatePluginToolsByRole("rewrite-granted",).map((t,) => t.name),).toEqual([],);
    expect(gatePluginToolsByRole("rewrite-granted", "member",).map((t,) => t.name),).toEqual(["ast_grep_rewrite",],);
  });

  test("unresolvable role still fails closed", () => {
    setFlag(true,);
    expect(gatePluginToolsByRole("missing-role",),).toEqual([],);
  });
});

/** One synthetic registry row — the metadata the gate must consult. */
function row(name: string, overrides: Partial<ToolRegistryEntry> = {},): ToolRegistryEntry {
  return {
    name,
    domain: "source-code",
    cost: "cheap",
    sideEffects: "none",
    minRole: ChatParticipantRole.Guest,
    requiresExternalTools: false,
    discoveryOnly: false,
    vendor: null,
    ...overrides,
  };
}

const SYNTHETIC_ROWS: readonly ToolRegistryEntry[] = [
  row("syn_read_ext", { requiresExternalTools: true, },),
  row("syn_write_ext", { sideEffects: "write", requiresExternalTools: true, },),
  row("syn_high_role", { minRole: ChatParticipantRole.Owner, },),
  row("syn_plain_write", { sideEffects: "write", },),
];

const SYNTHETIC_NAMES = ["syn_read_ext", "syn_write_ext", "syn_high_role", "syn_plain_write", "ordinary",];

describe("registry-metadata authorization", () => {
  beforeEach(() => {
    registry.unregisterAll();
    registry.register(plugin,);
    registry.addTools("tool-gate-test", SYNTHETIC_NAMES.map((name,) => tool(name,)),);
    registry.addAgentRoles("tool-gate-test", [{
      id: "syn-role",
      name: "Synthetic role",
      description: "names every synthetic tool",
      systemPrompt: "",
      tools: SYNTHETIC_NAMES,
    },],);
  },);

  const CASES: readonly {
    name: string;
    agentRole: string | null;
    participantRole: string | null;
    flag: boolean;
    expected: string[];
  }[] = [
    {
      name: "unassigned + flag on: no external, no write, no high-role row",
      agentRole: null,
      participantRole: ChatParticipantRole.Owner,
      flag: true,
      expected: ["ordinary",],
    },
    {
      name: "unassigned + flag off: the same denial comes from metadata, not a name list",
      agentRole: null,
      participantRole: null,
      flag: false,
      expected: ["ordinary",],
    },
    {
      name: "assigned member naming every tool: the owner-only row is denied",
      agentRole: "syn-role",
      participantRole: ChatParticipantRole.Member,
      flag: true,
      expected: ["syn_read_ext", "syn_write_ext", "syn_plain_write", "ordinary",],
    },
    {
      name: "assigned owner naming every tool: minRole satisfied",
      agentRole: "syn-role",
      participantRole: ChatParticipantRole.Owner,
      flag: true,
      expected: SYNTHETIC_NAMES,
    },
    {
      name: "assigned with an unresolved participant role ranks lowest",
      agentRole: "syn-role",
      participantRole: null,
      flag: true,
      expected: ["syn_read_ext", "syn_write_ext", "syn_plain_write", "ordinary",],
    },
    {
      name: "assigned + flag off: requiresExternalTools rows are denied",
      agentRole: "syn-role",
      participantRole: ChatParticipantRole.Owner,
      flag: false,
      expected: ["syn_high_role", "syn_plain_write", "ordinary",],
    },
  ];

  for (const testCase of CASES) {
    test(testCase.name, () => {
      setFlag(testCase.flag,);
      const gated = gatePluginToolsByRole(testCase.agentRole, testCase.participantRole, SYNTHETIC_ROWS,);
      expect(gated.map((t,) => t.name),).toEqual(testCase.expected,);
    },);
  }
});

describe("MCP rows in the role gate", () => {
  const mcpName = "files__read_file";
  const mcpRows: readonly ToolRegistryEntry[] = [
    row(mcpName, { domain: "mcp", sideEffects: "write", requiresExternalTools: true, },),
  ];

  const staticRow = TOOL_REGISTRY.find((entry,) => entry.name === "rtk_run")!;

  beforeEach(() => {
    registry.unregisterAll();
    registry.register(plugin,);
    registry.addTools("tool-gate-test", [tool(mcpName,), tool(staticRow.name,), tool("ordinary",),],);
    registry.addAgentRoles("tool-gate-test", [{
      id: "mcp-role",
      name: "MCP role",
      description: "names MCP and static external tools",
      systemPrompt: "",
      tools: [mcpName, staticRow.name, "ordinary",],
    },],);
  },);

  test("discovered MCP row obeys requiresExternalTools like the static control row", () => {
    setFlag(false,);
    const gated = gatePluginToolsByRole("mcp-role", ChatParticipantRole.Owner, TOOL_REGISTRY, mcpRows,).map((t,) =>
      t.name
    );

    expect(gated,).not.toContain(mcpName,);
    expect(gated,).not.toContain(staticRow.name,);
    expect(gated,).toEqual(["ordinary",],);
  });

  test("an assigned owner gets the MCP tool once the flag is on", () => {
    setFlag(true,);
    const gated = gatePluginToolsByRole("mcp-role", ChatParticipantRole.Owner, TOOL_REGISTRY, mcpRows,).map((t,) =>
      t.name
    );

    expect(gated,).toContain(mcpName,);
    expect(gated,).toContain(staticRow.name,);
    expect(gated,).toContain("ordinary",);
  });

  test("an unassigned persona never receives the discovered write tool", () => {
    setFlag(true,);
    const gated = gatePluginToolsByRole(null, ChatParticipantRole.Owner, TOOL_REGISTRY, mcpRows,).map((t,) => t.name);
    expect(gated,).not.toContain(mcpName,);
    expect(gated,).toEqual(["ordinary",],);
  });
});
