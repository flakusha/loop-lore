// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: a fake lean-ctx stdio MCP server is bridged through the real SDK into
 * registry `ToolDefinition`s. Tool errors stay tool errors, role gating uses
 * the native gate, and unload closes the transport before teardown.
 */

import { describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { join, } from "node:path";
import { createMcpBridgePlugin, } from "../../../packages/plugins/core/mcp-bridge/plugin";
import { gatePluginToolsByRole, } from "../../generation/generate-route/tool-gate";
import { registry, } from "../../plugins/registry";
import type { PluginContext, ToolDefinition, } from "../../plugins/types";

const FIXTURE = join(import.meta.dir, "fixtures", "fake-lean-ctx-server.ts",);

describe("MCP stdio bridge e2e", () => {
  test("bridges a fake lean-ctx server through registerTool with native gating", async () => {
    const manifest = createMcpBridgePlugin({
      config: {
        enabled: true,
        servers: {
          "lean-ctx": {
            transport: "stdio",
            command: process.execPath,
            args: [FIXTURE,],
            allowlist: ["ctx_read", "ctx_fail",],
            timeoutMs: 5000,
          },
        },
      },
    },);

    const defs: ToolDefinition[] = [];
    const context = {
      registerTool: (def: ToolDefinition,) => {
        defs.push(def,);
      },
      logger: { info() {}, warn() {}, error() {}, debug() {}, },
    } as unknown as PluginContext;

    try {
      await manifest.onLoad?.(context,);
      const names = defs.map((def,) => def.name);
      expect(names,).toContain("lean-ctx__ctx_read",);
      expect(names,).toContain("lean-ctx__ctx_fail",);

      const read = defs.find((def,) => def.name === "lean-ctx__ctx_read");
      const fail = defs.find((def,) => def.name === "lean-ctx__ctx_fail");
      expect(read?.parameters,).toMatchObject({
        type: "object",
        properties: { path: { type: "string", }, },
      },);

      expect(read?.timeoutMs,).toBe(5000,);
      expect(await read?.handler({ path: "notes.txt", },),).toEqual({
        content: "read:notes.txt",
        isError: false,
      },);

      const failure = await fail?.handler({},);
      expect(failure?.isError,).toBe(true,);
      expect(failure?.content,).toBe("fake lean-ctx failure",);

      // Same registry path as native tools: role list decides visibility.
      const pluginName = `mcp-bridge-e2e-${randomUUID()}`;
      const roleId = `mcp-bridge-role-${randomUUID()}`;
      registry.register({
        manifest: { name: pluginName, version: "1.0.0", description: "e2e", author: "test", },
        origin: "core",
        directory: "test",
      },);

      try {
        registry.addTools(pluginName, defs,);
        registry.addAgentRoles(pluginName, [{
          id: roleId,
          name: "e2e role",
          description: "e2e",
          systemPrompt: "e2e",
          tools: ["lean-ctx__ctx_read",],
        },],);

        const visible = gatePluginToolsByRole(roleId,).map((tool,) => tool.name);
        expect(visible,).toContain("lean-ctx__ctx_read",);
        expect(visible,).not.toContain("lean-ctx__ctx_fail",);
        expect(gatePluginToolsByRole("missing-role",),).toEqual([],);
      } finally {
        registry.unregister(pluginName,);
      }

      await manifest.onUnload?.();
      // A closed transport yields an error result, never a thrown exception.
      const afterUnload = await read?.handler({ path: "notes.txt", },);
      expect(afterUnload?.isError,).toBe(true,);
    } finally {
      await manifest.onUnload?.();
    }
  }, 15_000,);
});
