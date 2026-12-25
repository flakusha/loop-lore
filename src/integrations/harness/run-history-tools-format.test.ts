// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import type { HarnessOwnCall, HarnessOwnRun, } from "./run-history-db";
import {
  boundedRun,
  budgetTail,
  cleanField,
  cleanLine,
  idRequired,
  RUN_ID_PARAMETERS,
  RUN_LIST_PARAMETERS,
  runIdFrom,
  runListError,
} from "./run-history-tools-format";

function makeOwnRun(overrides: Partial<HarnessOwnRun> = {},): HarnessOwnRun {
  return {
    id: "run-1",
    status: "ok",
    task: "chat",
    taskType: "chat",
    model: "test/model",
    profile: "p1",
    turnId: "turn-1",
    startedAt: "2026-12-16T00:00:00.000Z",
    endedAt: "2026-12-16T00:00:01.000Z",
    latencyMs: 1000,
    tokensIn: 10,
    tokensOut: 20,
    costUsd: 0.01,
    toolCount: 1,
    error: null,
    gitSha: "abc123",
    branch: "dev",
    acpSessionId: "sess-1",
    ...overrides,
  };
}

function makeOwnCall(overrides: Partial<HarnessOwnCall> = {},): HarnessOwnCall {
  return {
    id: "call-1",
    status: "ok",
    model: null,
    turnId: null,
    startedAt: "2026-12-16T00:00:00.000Z",
    endedAt: null,
    latencyMs: 12,
    tokensIn: 3,
    tokensOut: 4,
    costUsd: 0.001,
    error: null,
    ...overrides,
  };
}

/** Build a call whose serialized JSON is exactly `target` chars long. */
function callOfSize(target: number, id: string,): HarnessOwnCall {
  const base = makeOwnCall({ id, error: "", },);
  const padding = target - JSON.stringify(base,).length;
  if (padding < 0) {
    throw new Error(`target ${target} is smaller than the call envelope`,);
  }

  return { ...base, error: "x".repeat(padding,), };
}

describe("own-run history parameter schemas", () => {
  it("RUN_ID_PARAMETERS requires a non-empty id and rejects extra properties", () => {
    const parameters = RUN_ID_PARAMETERS as {
      type?: unknown;
      required?: unknown;
      additionalProperties: unknown;
      properties: Record<string, unknown>;
    };

    expect(parameters.type,).toBe("object",);
    expect(parameters.required,).toEqual(["id",],);
    expect(parameters.additionalProperties,).toBe(false,);
    expect(Object.keys(parameters.properties,),).toEqual(["id",],);
    expect(parameters.properties.id,).toEqual({ type: "string", minLength: 1, },);
  });

  it("RUN_LIST_PARAMETERS bounds filters and limit while never requiring identity params", () => {
    const parameters = RUN_LIST_PARAMETERS as {
      type?: unknown;
      required?: unknown;
      additionalProperties: unknown;
      properties: Record<string, unknown>;
    };

    expect(parameters.type,).toBe("object",);
    expect(parameters.required,).toBeUndefined();
    expect(parameters.additionalProperties,).toBe(false,);
    expect(Object.keys(parameters.properties,).sort(),).toEqual([
      "cursor",
      "limit",
      "model",
      "status",
    ],);

    expect(parameters.properties.status,).toEqual({
      type: "string",
      minLength: 1,
      maxLength: 128,
    },);

    expect(parameters.properties.model,).toEqual({
      type: "string",
      minLength: 1,
      maxLength: 128,
    },);

    expect(parameters.properties.limit,).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 50,
    },);

    expect(parameters.properties.cursor,).toEqual({ type: "string", minLength: 1, },);
  });
});

describe("cleanField", () => {
  it("returns null for null and blank values", () => {
    expect(cleanField(null, 10,),).toBeNull();
    expect(cleanField("", 10,),).toBeNull();
    expect(cleanField("   \n\t ", 10,),).toBeNull();
    expect(cleanField("abc", 0,),).toBeNull();
  });

  it("collapses whitespace to single spaces, trims, and truncates at the cap", () => {
    expect(cleanField("  hello \n\t world  ", 100,),).toBe("hello world",);
    expect(cleanField("abcde", 3,),).toBe("abc",);
    expect(cleanField("abc", 3,),).toBe("abc",);
    // Trailing whitespace is trimmed before slicing, so it never wastes cap.
    expect(cleanField("  abc   ", 3,),).toBe("abc",);
  });
});

describe("boundedRun", () => {
  it("caps free-text and identifier fields and drops payload-only columns", () => {
    const run = makeOwnRun({
      task: "  line1\nline2\t" + "x".repeat(600,),
      status: "s".repeat(200,),
      model: "  m\nnn  ".repeat(60,),
      error: "  failed\nbecause\t" + "e".repeat(600,),
    },);

    const result = boundedRun(run,);

    expect(result.id,).toBe("run-1",);
    expect((result.status as string).length,).toBe(128,);
    expect((result.model as string).length,).toBe(128,);
    expect((result.task as string).length,).toBe(500,);
    expect(result.task,).toStartWith("line1 line2 ",);
    expect(result.task,).not.toContain("\n",);
    expect((result.error as string).length,).toBe(500,);
    expect(result.error,).toStartWith("failed because ",);
    expect(result.error,).not.toContain("\t",);
    // Numeric and timestamp fields pass through untouched.
    expect(result.startedAt,).toBe("2026-12-16T00:00:00.000Z",);
    expect(result.endedAt,).toBe("2026-12-16T00:00:01.000Z",);
    expect(result.latencyMs,).toBe(1000,);
    expect(result.tokensIn,).toBe(10,);
    expect(result.tokensOut,).toBe(20,);
    expect(result.costUsd,).toBe(0.01,);
    expect(result.toolCount,).toBe(1,);
    expect(result.gitSha,).toBe("abc123",);
    expect(result.branch,).toBe("dev",);
    expect(result,).not.toHaveProperty("acpSessionId",);
  });

  it("cleans blank nullable fields to null rather than empty strings", () => {
    const result = boundedRun(makeOwnRun({ model: "  \n ", error: "   ", },),);

    expect(result.model,).toBeNull();
    expect(result.error,).toBeNull();
  });
});

describe("cleanLine", () => {
  it("truncates id/status and cleans the nullable fields while keeping the rest", () => {
    const line = makeOwnCall({
      id: "i".repeat(200,),
      status: "s".repeat(200,),
      model: "model\nname",
      turnId: "  turn \t id  ",
      error: "  boom\n now\t" + "e".repeat(600,),
    },);

    const cleaned = cleanLine(line,);

    expect(cleaned.id,).toBe("i".repeat(128,),);
    expect(cleaned.status,).toBe("s".repeat(128,),);
    expect(cleaned.model,).toBe("model name",);
    expect(cleaned.turnId,).toBe("turn id",);
    expect((cleaned.error as string).length,).toBe(500,);
    expect(cleaned.error,).toStartWith("boom now ",);
    expect(cleaned.startedAt,).toBe(line.startedAt,);
    expect(cleaned.latencyMs,).toBe(12,);
    expect(cleaned.tokensIn,).toBe(3,);
    expect(cleaned.tokensOut,).toBe(4,);
    expect(cleaned.costUsd,).toBe(0.001,);
  });

  it("keeps null nullable fields null", () => {
    const cleaned = cleanLine(makeOwnCall(),);

    expect(cleaned.model,).toBeNull();
    expect(cleaned.turnId,).toBeNull();
    expect(cleaned.error,).toBeNull();
  });
});

describe("budgetTail", () => {
  it("returns an empty tail for no lines", () => {
    expect(budgetTail([],),).toEqual({ lines: [], truncated: false, },);
  });

  it("keeps every line oldest-first when the total fits", () => {
    const lines = [
      makeOwnCall({ id: "call-1", },),
      makeOwnCall({ id: "call-2", },),
      makeOwnCall({ id: "call-3", },),
    ];

    const result = budgetTail(lines,);

    expect(result.truncated,).toBe(false,);
    expect(result.lines.map((line,) => line.id),).toEqual(["call-1", "call-2", "call-3",],);
  });

  it("keeps lines totaling exactly the 8000-char cap", () => {
    const older = callOfSize(4000, "older",);
    const newer = callOfSize(4000, "newer",);

    const result = budgetTail([older, newer,],);

    expect(result.truncated,).toBe(false,);
    expect(result.lines.map((line,) => line.id),).toEqual(["older", "newer",],);
  });

  it("drops the oldest line once the cap would be exceeded", () => {
    const older = callOfSize(4000, "older",);
    const newer = callOfSize(4001, "newer",);

    const result = budgetTail([older, newer,],);

    expect(result.truncated,).toBe(true,);
    expect(result.lines.map((line,) => line.id),).toEqual(["newer",],);
  });

  it("drops only as many oldest lines as needed to fit the newest tail", () => {
    const oldest = callOfSize(5000, "oldest",);
    const middle = callOfSize(4000, "middle",);
    const newest = callOfSize(4000, "newest",);

    const result = budgetTail([oldest, middle, newest,],);

    expect(result.truncated,).toBe(true,);
    expect(result.lines.map((line,) => line.id),).toEqual(["middle", "newest",],);
  });

  it("always keeps the newest line even when it alone exceeds the cap", () => {
    const huge = callOfSize(9000, "huge",);

    const result = budgetTail([makeOwnCall({ id: "oldest", },), huge,],);

    expect(result.truncated,).toBe(true,);
    expect(result.lines.map((line,) => line.id),).toEqual(["huge",],);

    const solo = budgetTail([huge,],);

    expect(solo.truncated,).toBe(false,);
    expect(solo.lines.map((line,) => line.id),).toEqual(["huge",],);
  });
});

describe("runIdFrom", () => {
  it("trims a present id and ignores non-id params", () => {
    expect(runIdFrom({ id: "  run-1  ", },),).toBe("run-1",);
    expect(runIdFrom({ id: "run-1", actorId: "actor-b", chatId: "chat-b", },),).toBe("run-1",);
  });

  it("returns null for absent, blank, or non-string ids", () => {
    for (
      const params of [
        {},
        { id: "", },
        { id: "   \n", },
        { id: null, },
        { id: 42, },
        { id: ["run-1",], },
      ] as const
    ) {
      expect(runIdFrom(params,),).toBeNull();
    }
  });
});

describe("structured error helpers", () => {
  it("idRequired returns the run_id_required envelope", () => {
    const result = idRequired();

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,),).toEqual({
      error: "run_id_required",
      message: "id must be a non-empty string",
    },);
  });

  it("runListError carries the supplied code and message in an error envelope", () => {
    const result = runListError("run_list_invalid", 'bad "cursor" supplied',);

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,),).toEqual({
      error: "run_list_invalid",
      message: 'bad "cursor" supplied',
    },);
  });
});
