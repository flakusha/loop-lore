// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `executePluginTool` / `undoPluginTool` receipt tests: a destructive call's
 * receipt is redeemable once inside its window, stays bounded in count, and
 * expires. Parallel-safe: each test owns its own receipt map entries and
 * restores the clock in `afterEach`.
 */
import { afterEach, describe, expect, setSystemTime, test, } from "bun:test";
import { executePluginTool, undoPluginTool, } from "./tool-executor";
import type { DestructiveToolSpec, ToolDefinition, ToolExecutionContext, } from "./types";

interface UndoProbe {
  readonly tool: ToolDefinition;
  readonly calls: string[];
}

/** Explicit in-scope context so the test never depends on git root detection. */
const CTX = { scope: { cwd: process.cwd(), root: process.cwd(), env: {}, }, } as unknown as ToolExecutionContext;

/** A delete tool whose undo records the receipts it was asked to reverse. */
function destructiveTool(): UndoProbe {
  const calls: string[] = [];
  const destructive: DestructiveToolSpec = {
    changeLog: "deletes stale rows",
    dryRun: async () => ({ confirmed: true, }),
    undo: async (receipt,) => {
      calls.push(receipt,);
    },
  };

  const tool: ToolDefinition = {
    name: "undo-probe-wipe",
    description: "d",
    parameters: {},
    writeAuthority: "delete",
    destructive,
    handler: async () => ({ content: "deleted", }),
  };

  return { tool, calls, };
}

/** Execute one destructive call and return its receipt. */
async function callReceipt(probe: UndoProbe,): Promise<string> {
  const result = await executePluginTool(probe.tool, {}, CTX,);
  expect(result.isError,).toBeUndefined();
  const receipt = result.metadata?.receipt;
  if (typeof receipt !== "string") throw new Error("expected a receipt",);
  return receipt;
}

afterEach(() => {
  setSystemTime();
},);

describe("undoPluginTool receipt window", () => {
  test("a receipt reverses its call once", async () => {
    const probe = destructiveTool();
    const receipt = await callReceipt(probe,);

    expect(await undoPluginTool(receipt,),).toBe(true,);
    expect(probe.calls,).toEqual([receipt,],);
    expect(await undoPluginTool(receipt,),).toBe(false,);
    expect(probe.calls,).toEqual([receipt,],);
  });

  test("an expired receipt is refused without running undo", async () => {
    setSystemTime(new Date("2027-01-01T00:00:00.000Z",),);
    const probe = destructiveTool();
    const receipt = await callReceipt(probe,);

    // Any request past the documented 15-minute window is refused.
    setSystemTime(new Date("2027-01-01T01:00:00.000Z",),);
    expect(await undoPluginTool(receipt,),).toBe(false,);
    expect(probe.calls,).toEqual([],);
  });

  test("retained receipts stay bounded, evicting the oldest", async () => {
    const probe = destructiveTool();
    const first = await callReceipt(probe,);
    let last = first;
    for (let i = 0; i < 100; i += 1) {
      last = await callReceipt(probe,);
    }

    expect(await undoPluginTool(first,),).toBe(false,);
    expect(await undoPluginTool(last,),).toBe(true,);
  });
});
