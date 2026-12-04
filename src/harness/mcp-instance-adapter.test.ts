// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Isolated adapter tests: injected registry, client factory and clock only.
 * No process, socket, timer, real MCP server, LSP or Serena binary is used.
 */
import { describe, expect, it, } from "bun:test";
import {
  createInstanceRegistry,
  type InstanceKey,
} from "./instance-registry";
import {
  createMcpInstanceAdapter,
  type McpBackendClient,
  type McpInstanceAdapter,
  type McpQueryParams,
} from "./mcp-instance-adapter";

interface Anchor {
  id: number;
}

interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

interface FakeClient extends McpBackendClient {
  calls: ToolCall[];
  closed: number;
}

interface FixtureOptions {
  allowedTools?: readonly string[];
  maxInstances?: number;
  maxResults?: number;
  maxChars?: number;
  idleTtlMs?: number;
  failCanonicalize?: boolean;
  respond?: (call: ToolCall,) => unknown;
}

function fixture(options: FixtureOptions = {},) {
  let clock = 1_000;
  const created: InstanceKey[] = [];
  const connected: InstanceKey[] = [];
  const clients: FakeClient[] = [];
  const registry = createInstanceRegistry<Anchor>({
    create: (key: InstanceKey,): Anchor => {
      created.push(key,);
      return { id: created.length, };
    },
    canonicalize: options.failCanonicalize === true
      ? (): string => {
        throw new Error("bad root",);
      }
      : (root: string,): string => root,
    now: (): number => clock,
    maxInstances: options.maxInstances ?? 2,
    idleTtlMs: options.idleTtlMs ?? 10,
  },);

  const adapter: McpInstanceAdapter = createMcpInstanceAdapter<Anchor>({
    registry,
    allowedTools: options.allowedTools ?? ["alpha",],
    connect: (key: InstanceKey,): McpBackendClient => {
      connected.push(key,);
      const calls: ToolCall[] = [];
      const client: FakeClient = {
        calls,
        closed: 0,
        async callTool(name: string, args: Record<string, unknown>,): Promise<unknown> {
          const call = { name, args, };
          calls.push(call,);
          return options.respond?.(call,) ?? { content: [{ type: "text", text: "ok", },], };
        },
        async close(): Promise<void> {
          client.closed += 1;
        },
      };

      clients.push(client,);
      return client;
    },
    maxResults: options.maxResults,
    maxChars: options.maxChars,
  },);

  return {
    adapter,
    registry,
    created,
    connected,
    clients,
    advance: (ms: number,): void => {
      clock += ms;
    },
  };
}

function params(overrides: Partial<McpQueryParams> = {},): McpQueryParams {
  return {
    root: "/repo",
    head: "head-a",
    toolchain: "tsgo-5.9",
    principal: "user:u1",
    tool: "alpha",
    args: {},
    ...overrides,
  };
}

describe("MCP instance adapter", () => {
  it("shares one client for the same root+HEAD+toolchain+principal", async () => {
    const f = fixture();
    const first = await f.adapter.query(params(),);
    const second = await f.adapter.query(params(),);

    expect(first.ok,).toBe(true,);
    expect(second.ok,).toBe(true,);
    expect(f.connected,).toHaveLength(1,);
    expect(f.created,).toHaveLength(1,);
    expect(f.clients[0]?.calls,).toHaveLength(2,);
    expect(f.clients[0]?.calls[0]?.name,).toBe("alpha",);
    expect(f.clients[0]?.closed,).toBe(0,);
  });

  it("separates principals and roots, passing capacity refusal through", async () => {
    const f = fixture({ maxInstances: 2, },);
    expect((await f.adapter.query(params(),)).ok,).toBe(true,);
    expect((await f.adapter.query(params({ principal: "user:u2", },),)).ok,).toBe(true,);
    expect(f.connected,).toHaveLength(2,);

    const refused = await f.adapter.query(params({ root: "/other", },),);
    expect(refused.ok,).toBe(false,);
    if (!refused.ok) { expect(refused.error.code,).toBe("capacity",); }
    expect(f.connected,).toHaveLength(2,);
    expect(f.created,).toHaveLength(2,);
  });

  it("denies a non-allowlisted tool before any client is created", async () => {
    const f = fixture();
    const result = await f.adapter.query(params({ tool: "not_allowed", },),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error.code,).toBe("tool_denied",); }
    expect(f.connected,).toHaveLength(0,);
    expect(f.clients,).toHaveLength(0,);
  });

  it("releases the lease when callTool throws", async () => {
    const f = fixture({
      respond: (): unknown => {
        throw new Error("backend exploded",);
      },
    },);

    const result = await f.adapter.query(params(),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error.code,).toBe("call_failed",);
      expect(result.error.message,).toContain("backend exploded",);
    }

    expect(f.registry.liveCount,).toBe(1,);
    f.advance(20,);
    expect(await f.registry.sweep(),).toBe(1,);
  });

  it("caps result items and truncates text", async () => {
    const f = fixture({
      maxResults: 2,
      maxChars: 5,
      respond: (): unknown => ({
        content: Array.from({ length: 5, }, (_unused: unknown, i: number,) => ({
          type: "text",
          text: `value-${i}`,
        }),),
      }),
    },);

    const result = await f.adapter.query(params(),);

    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(result.items,).toEqual(["value", "value",],);
      expect(result.truncated,).toBe(true,);
      for (const item of result.items) {
        expect(item.length,).toBeLessThanOrEqual(5,);
      }
    }
  });

  it("passes an invalid-root refusal through without connecting", async () => {
    const f = fixture({ failCanonicalize: true, },);
    const result = await f.adapter.query(params(),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error.code,).toBe("invalid_root",); }
    expect(f.connected,).toHaveLength(0,);
  });
});
