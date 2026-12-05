// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeEach, describe, expect, test, } from "bun:test";
import { EXTERNAL_TOOLS_ENV, } from "../../harness/external-tools";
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
  test("unassigned persona keeps every tool when the flag is off", () => {
    setFlag(false,);
    expect(gatePluginToolsByRole(null,).map((t,) => t.name),).toEqual([
      "rtk_run",
      "ctx_call",
      "ordinary",
      "ast_grep_search",
      "ast_grep_rewrite",
    ],);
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

    expect(gatePluginToolsByRole("rewrite-granted",).map((t,) => t.name),).toEqual(["ast_grep_rewrite",],);
  });

  test("unresolvable role still fails closed", () => {
    setFlag(true,);
    expect(gatePluginToolsByRole("missing-role",),).toEqual([],);
  });
});
