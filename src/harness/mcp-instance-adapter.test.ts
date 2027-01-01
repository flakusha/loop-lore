// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Isolated adapter tests: the registry is the only client owner — its `create`
 * is the fake client factory and its `dispose` closes the client. Injected
 * clock only; no process, socket, timer, real MCP server, LSP or Serena binary.
 */
import { describe, expect, it, } from "bun:test";
import {
  createInstanceRegistry,
  type InstanceKey,
} from "./instance-registry";
import {
  createMcpInstanceAdapter,
  type McpBackendClient,
  type McpCallAuditEntry,
  type McpCallAuditSink,
  type McpInstanceAdapter,
  type McpQueryParams,
} from "./mcp-instance-adapter";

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
  failConnect?: boolean;
  respond?: (call: ToolCall,) => unknown;
  audit?: McpCallAuditSink;
}

function fixture(options: FixtureOptions = {},) {
  let clock = 1_000;
  const created: InstanceKey[] = [];
  const clients: FakeClient[] = [];
  const registry = createInstanceRegistry<Promise<McpBackendClient>>({
    create: (key: InstanceKey,): Promise<McpBackendClient> => {
      created.push(key,);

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
      return options.failConnect === true
        ? Promise.reject(new Error("connect exploded",),)
        : Promise.resolve(client,);
    },

    dispose: async (pending: Promise<McpBackendClient>,): Promise<void> => {
      const client = await pending;
      await client.close?.();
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

  const adapter: McpInstanceAdapter = createMcpInstanceAdapter({
    registry,
    allowedTools: options.allowedTools ?? ["alpha",],
    maxResults: options.maxResults,
    maxChars: options.maxChars,
    audit: options.audit,
  },);

  return {
    adapter,
    registry,
    created,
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
  it("shares one registry-owned client for the same key", async () => {
    const f = fixture();
    const first = await f.adapter.query(params(),);
    const second = await f.adapter.query(params(),);

    expect(first.ok,).toBe(true,);
    expect(second.ok,).toBe(true,);
    expect(f.created,).toHaveLength(1,);
    expect(f.clients,).toHaveLength(1,);
    expect(f.clients[0]?.calls,).toHaveLength(2,);
    expect(f.clients[0]?.calls[0]?.name,).toBe("alpha",);
    expect(f.clients[0]?.closed,).toBe(0,);
  });

  it("separates principals and roots, passing capacity refusal through", async () => {
    const f = fixture({ maxInstances: 2, },);
    expect((await f.adapter.query(params(),)).ok,).toBe(true,);
    expect((await f.adapter.query(params({ principal: "user:u2", },),)).ok,).toBe(true,);
    expect(f.created,).toHaveLength(2,);

    const refused = await f.adapter.query(params({ root: "/other", },),);

    expect(refused.ok,).toBe(false,);
    if (!refused.ok) { expect(refused.error.code,).toBe("capacity",); }
    expect(f.created,).toHaveLength(2,);
  });

  it("denies a non-allowlisted tool before any client is created", async () => {
    const f = fixture();
    const result = await f.adapter.query(params({ tool: "not_allowed", },),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error.code,).toBe("tool_denied",); }
    expect(f.created,).toHaveLength(0,);
    expect(f.clients,).toHaveLength(0,);
  });

  it("closes the client exactly once on idle eviction, then creates a fresh one", async () => {
    const f = fixture();
    expect((await f.adapter.query(params(),)).ok,).toBe(true,);
    expect((await f.adapter.query(params(),)).ok,).toBe(true,);
    expect(f.created,).toHaveLength(1,);
    expect(f.clients[0]?.closed,).toBe(0,);

    f.advance(20,);
    expect(await f.registry.sweep(),).toBe(1,);
    expect(f.clients[0]?.closed,).toBe(1,);

    expect((await f.adapter.query(params(),)).ok,).toBe(true,);
    expect(f.created,).toHaveLength(2,);
    expect(f.registry.liveCount,).toBe(1,);
    expect(f.clients[1]?.closed,).toBe(0,);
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

  it("reports a rejected client promise as connect_failed", async () => {
    const f = fixture({ failConnect: true, },);
    const result = await f.adapter.query(params(),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error.code,).toBe("connect_failed",);
      expect(result.error.message,).toContain("connect exploded",);
    }

    expect(f.created,).toHaveLength(1,);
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

  it("passes an invalid-root refusal through without creating a client", async () => {
    const f = fixture({ failCanonicalize: true, },);
    const result = await f.adapter.query(params(),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error.code,).toBe("invalid_root",); }
    expect(f.created,).toHaveLength(0,);
  });

  it("audits exactly the invoked tool, not the offered allowlist", async () => {
    const rows: McpCallAuditEntry[] = [];
    const f = fixture({
      allowedTools: ["alpha", "beta", "gamma",],
      audit: (entry,) => {
        rows.push(entry,);
      },
    },);

    const invoked = await f.adapter.query(params({ runId: "run-1", },),);
    const denied = await f.adapter.query(params({ tool: "delta", runId: "run-1", },),);

    expect(invoked.ok,).toBe(true,);
    expect(denied.ok,).toBe(false,);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.tool,).toBe("alpha",);
    expect(rows[0]?.callerId,).toBe("user:u1",);
    expect(rows[0]?.runId,).toBe("run-1",);
    expect(rows[0]?.timestamp,).toBeString();
  });

  it("a throwing audit sink never fails the tool call", async () => {
    const f = fixture({
      audit: () => {
        throw new Error("sink down",);
      },
    },);

    const result = await f.adapter.query(params(),);
    expect(result.ok,).toBe(true,);
  });
});
