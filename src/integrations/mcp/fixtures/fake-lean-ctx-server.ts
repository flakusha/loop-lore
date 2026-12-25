// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Fake lean-ctx MCP server: real stdio protocol, deterministic tool results. */

import { McpServer, } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport, } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z, } from "zod";

const server = new McpServer({ name: "fake-lean-ctx", version: "1.0.0", },);

server.registerTool("ctx_read", {
  description: "Read a fake file",
  inputSchema: { path: z.string(), },
}, async ({ path, },) => ({
  content: [{ type: "text", text: `read:${path}`, },],
}),);

server.registerTool("ctx_fail", {
  description: "Return an MCP tool error",
  inputSchema: {},
}, async () => ({
  content: [{ type: "text", text: "fake lean-ctx failure", },],
  isError: true,
}),);

await server.connect(new StdioServerTransport(),);
