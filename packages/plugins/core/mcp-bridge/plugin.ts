// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * mcp-bridge — core plugin that connects configured MCP servers and registers
 * their allowlisted tools through the normal `registerTool()` hook.
 *
 * Registration is the only bridge: the LLM egress, role gate, timeout race and
 * result sanitization stay in the existing plugin path. A failed server is
 * skipped (with a warning), never fatal to plugin loading.
 */

import { loadConfig, } from "../../../../src/config/load";
import type { McpConfig, } from "../../../../src/config/schema";
import type { McpClientConfig, } from "../../../../src/integrations/mcp/client";
import { McpClient, mcpErrorText, mcpToolToDefinition, } from "../../../../src/integrations/mcp/client";
import { registry, } from "../../../../src/plugins/registry";
import type { PluginManifest, } from "../../../../src/plugins/types";

/** Test seams: config and client construction (no fixed process/env in tests). */
export interface McpBridgeDeps {
  config?: McpConfig;
  createClient?: (config: McpClientConfig,) => McpClient;
}

/** Build the MCP bridge manifest. */
export function createMcpBridgePlugin(deps: McpBridgeDeps = {},): PluginManifest {
  const clients: McpClient[] = [];

  return {
    name: "mcp-bridge",
    version: "1.0.0",
    description: "Registers allowlisted tools from configured MCP servers",
    author: "loop-lore team",
    license: "Apache-2.0",

    async onLoad(context,) {
      let config = deps.config;
      if (!config) {
        try {
          config = loadConfig().mcp;
        } catch {
          return;
        }
      }

      if (!config?.enabled) return;

      for (const [namespace, server,] of Object.entries(config.servers ?? {},)) {
        if (server.enabled === false) continue;
        const allowlist = server.allowlist ?? [];
        if (allowlist.length === 0) continue;

        let client: McpClient | undefined;
        try {
          client = deps.createClient
            ? deps.createClient({ namespace, server, },)
            : new McpClient({ namespace, server, },);

          await client.connect();

          const taken = new Set(registry.getAllTools().map((tool,) => tool.name),);
          for (const tool of await client.listTools()) {
            if (!allowlist.includes(tool.name,)) continue;
            const def = mcpToolToDefinition(client, tool, taken,);
            if (!def) {
              context.logger.warn("MCP tool name collides with a registered tool — skipped", {
                namespace,
                tool: tool.name,
              },);

              continue;
            }

            context.registerTool(def,);
            taken.add(def.name,);
          }

          clients.push(client,);
        } catch (error) {
          if (client) await client.close().catch(() => {/* close failure is reported in the warning below */},);
          context.logger.warn("MCP server unavailable — no tools registered", {
            namespace,
            error: mcpErrorText(error,),
          },);
        }
      }
    },

    async onUnload() {
      // ponytail: allSettled so one broken transport cannot skip the others.
      await Promise.allSettled(clients.map((client,) => client.close()),);
      clients.length = 0;
    },
  };
}

/** Production manifest discovered by the plugin loader. */
export const plugin = createMcpBridgePlugin();
