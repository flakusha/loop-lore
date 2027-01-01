// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The `fs/read_text_file` line-range slice on mixed-EOL files: the range
 * splits on the file's DOMINANT terminator, never on whichever terminator
 * happens to come first, and never strands a `\r` on a returned line.
 *
 * Resource contract (parallel-safe): the probe is a bare in-process slice
 * (no spawn, no ports, no filesystem, no process env, no shared store), so
 * every case owns everything it touches.
 */
import { describe, expect, it, } from "bun:test";
import { AcpServerRequests, } from "./acp-server-requests";
import { type HarnessUsageReport, } from "./adapter-types";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import { McpOverAcpBridge, type McpOverAcpOptions, } from "./mcp-over-acp";

/** Knobs for the fs bridge probe; every unset bridge stays inert. */
interface FsSliceProbeOptions {
  read: (path: string,) => Promise<string>;
  write?: (path: string, content: string,) => Promise<void>;
  countRequest?: (tool: string,) => string | null;
  mcp?: McpOverAcpOptions;
}

/** The fs bridge alone: every other slice of the connection stays inert. */
class FsSliceProbe extends AcpServerRequests {
  protected readonly modelConfigId = "probe";

  constructor(options: FsSliceProbeOptions,) {
    super({
      command: [],
      readTextFile: options.read,
      ...(options.write === undefined ? {} : { writeTextFile: options.write, }),
      ...(options.countRequest === undefined ? {} : { countRequest: options.countRequest, }),
    },);

    this.mcp = options.mcp === undefined ? null : new McpOverAcpBridge(options.mcp,);
  }

  /** Serve one `fs/read_text_file` ask through the real request path. */
  read(params: unknown,): Promise<unknown> {
    return this.handleServerRequest("fs/read_text_file", params,);
  }

  /** Serve one `fs/write_text_file` ask through the real request path. */
  write(params: unknown,): Promise<unknown> {
    return this.handleServerRequest("fs/write_text_file", params,);
  }

  /** Serve one `mcp/*` ask through the real request path. */
  mcpRequest(method: string, params: unknown,): Promise<unknown> {
    return this.handleServerRequest(method, params,);
  }

  protected toCoreModelId(wireModelId: string,): string {
    return wireModelId;
  }
  protected toWireModelId(modelId: string,): string {
    return modelId;
  }
  protected advertisedModelIds(): string[] {
    return [];
  }
  protected applySessionModel(): Promise<void> {
    return Promise.resolve();
  }
  protected fetchQuotaReports(): Promise<HarnessUsageReport[] | null> {
    return Promise.resolve(null,);
  }
  protected ensureSession(): Promise<{ sessionId: string; options: unknown }> {
    return Promise.resolve({ sessionId: "probe", options: {}, },);
  }
  protected ensureTransport(): Promise<void> {
    return Promise.resolve();
  }
}

/** The slice the bridge returns for a 1-based `line` / `limit` request. */
async function slice(text: string, line: number, limit: number,): Promise<string> {
  const probe = new FsSliceProbe({ read: () => Promise.resolve(text,), },);
  const result = await probe.read({ path: "note.txt", line, limit, },) as { content: string };
  return result.content;
}

describe("fs/read_text_file line slice terminator", () => {
  it("splits an LF-majority file on \\n and strands no \\r", async () => {
    // One CRLF line among three LF lines.
    const content = await slice("one\ntwo\r\nthree\nfour\n", 2, 3,);

    expect(content,).toBe("two\nthree\nfour",);
    expect(content.includes("\r",),).toBe(false,);
  });

  it("splits a CRLF-majority file on \\r\\n and strands no \\r", async () => {
    // One LF line among three CRLF lines, and the LF line comes FIRST.
    const content = await slice("one\ntwo\r\nthree\r\nfour\r\n", 2, 2,);

    expect(content,).toBe("three\r\nfour",);
    expect(content.replaceAll("\r\n", "",).includes("\r",),).toBe(false,);
  });

  it("keeps pure-CRLF, pure-LF and pure-CR files on their own terminator", async () => {
    expect(await slice("one\r\ntwo\r\nthree\r\n", 2, 2,),).toBe("two\r\nthree",);
    expect(await slice("one\ntwo\nthree", 2, 2,),).toBe("two\nthree",);
    expect(await slice("one\rtwo\rthree", 2, 1,),).toBe("two",);
  });

  it("breaks a mixed-file tie on \\n so no two lines weld together", async () => {
    // One CRLF and one bare LF: equal counts. Splitting on `\\r\\n` here would
    // weld the LF-terminated line onto the next one; splitting on `\\n` keeps
    // the line structure and only drops the stranded `\\r`.
    const content = await slice("one\r\ntwo\nthree", 2, 2,);

    expect(content,).toBe("two\nthree",);
    expect(content.includes("\r",),).toBe(false,);
  });

  it("leaves empty and single-line no-EOL input unchanged", async () => {
    expect(await slice("", 2, 2,),).toBe("",);
    expect(await slice("only", 1, 1,),).toBe("only",);
    expect(await slice("only", 2, 1,),).toBe("",);
  });
});

describe("fs bridge request budget", () => {
  it("refuses a read the budget stops and never calls the reader", async () => {
    const reads: string[] = [];
    const tools: string[] = [];
    const probe = new FsSliceProbe({
      read: (path,) => {
        reads.push(path,);
        return Promise.resolve("body",);
      },
      countRequest: (tool,) => {
        tools.push(tool,);
        return "toolCalls: 1 tool calls used (ceiling 1)";
      },
    },);

    const refusal = await probe.read({ path: "note.txt", },).catch((error: unknown,) => error);

    expect(refusal,).toBeInstanceOf(JsonRpcRequestError,);
    expect((refusal as JsonRpcRequestError).code,).toBe(-32000,);
    expect((refusal as JsonRpcRequestError).message,).toContain("budget_exceeded (fs_read)",);
    expect(tools,).toEqual(["fs_read",],);
    expect(reads,).toEqual([],);
  });

  it("counts an allowed write as one unit and still writes", async () => {
    const writes: string[] = [];
    const tools: string[] = [];
    const probe = new FsSliceProbe({
      read: () => Promise.resolve("",),
      write: (path, content,) => {
        writes.push(`${path}:${content}`,);
        return Promise.resolve();
      },
      countRequest: (tool,) => {
        tools.push(tool,);
        return null;
      },
    },);

    await probe.write({ path: "note.txt", content: "hi", },);

    expect(tools,).toEqual(["fs_write",],);
    expect(writes,).toEqual(["note.txt:hi",],);
  });
});

describe("MCP bridge request budget", () => {
  it("counts an allowed MCP request as one unit and serves it", async () => {
    const tools: string[] = [];
    const probe = new FsSliceProbe({
      read: () => Promise.resolve("",),
      mcp: { context: () => null, },
      countRequest: (tool,) => {
        tools.push(tool,);
        return null;
      },
    },);

    const result = await probe.mcpRequest("mcp/ping", {},);

    expect(result,).toEqual({},);
    expect(tools,).toEqual(["mcp_ping",],);
  });

  it("refuses an MCP request the budget stops and never reaches the bridge", async () => {
    let reached = false;
    const tools: string[] = [];
    const probe = new FsSliceProbe({
      read: () => Promise.resolve("",),
      mcp: {
        context: () => {
          reached = true;
          return null;
        },
      },
      countRequest: (tool,) => {
        tools.push(tool,);
        return "toolCalls: 1 tool calls used (ceiling 1)";
      },
    },);

    const refusal = await probe.mcpRequest("mcp/call_tool", { name: "anything", },)
      .catch((error: unknown,) => error);

    expect(refusal,).toBeInstanceOf(JsonRpcRequestError,);
    expect((refusal as JsonRpcRequestError).code,).toBe(-32000,);
    expect((refusal as JsonRpcRequestError).message,).toContain("budget_exceeded (mcp_call)",);
    expect(tools,).toEqual(["mcp_call",],);
    expect(reached,).toBe(false,);
  });
});
