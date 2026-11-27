// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { createExternalToolCommands, } from "./external-tools";
import "./index";
import { getCommandCapabilities, getCommandRequirement, } from "./registry";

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

  test("ctx parses a JSON object into tool args", async () => {
    const { calls, commands, } = stubbed();
    const result = await commands.ctx(["ctx_tree", '{"path":"."}',], commandCtx,);
    expect(result.handled,).toBe(true,);
    expect(calls,).toEqual([{ name: "ctx_call", params: { tool: "ctx_tree", args: { path: ".", }, }, },],);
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
    const { calls, commands, } = stubbed();
    const badJson = await commands.ctx(["ctx_tree", "{oops",], commandCtx,);
    const wrongShape = await commands.ctx(["ctx_tree", "[]",], commandCtx,);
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
});
