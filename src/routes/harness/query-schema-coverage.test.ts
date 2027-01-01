// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioral tests for the harness query-schema coercion helpers and
 * sandbox-files refusal status mapping.
 */
import { describe, expect, it, } from "bun:test";
import { HARNESS_RESULTS, HARNESS_TASK_TYPES, } from "../../harness/types";
import { asResult, asTaskType, filesErrorStatus, } from "./query-schema";

describe("asTaskType", () => {
  it("accepts every shared task type", () => {
    for (const taskType of HARNESS_TASK_TYPES) {
      expect(asTaskType(taskType,),).toBe(taskType,);
    }
  });

  it("rejects unknown strings and non-string values", () => {
    expect(asTaskType("bogus",),).toBeUndefined();
    expect(asTaskType("",),).toBeUndefined();
    expect(asTaskType("CHAT",),).toBeUndefined();
    expect(asTaskType(null,),).toBeUndefined();
    expect(asTaskType(Number.NaN,),).toBeUndefined();
    expect(asTaskType({},),).toBeUndefined();
    expect(asTaskType(["chat",],),).toBeUndefined();
  });
});

describe("asResult", () => {
  it("accepts every shared run outcome", () => {
    for (const result of HARNESS_RESULTS) {
      expect(asResult(result,),).toBe(result,);
    }
  });

  it("rejects unknown strings and non-string values", () => {
    expect(asResult("OK",),).toBeUndefined();
    expect(asResult("success",),).toBeUndefined();
    expect(asResult("",),).toBeUndefined();
    expect(asResult(null,),).toBeUndefined();
    expect(asResult(1,),).toBeUndefined();
    expect(asResult({},),).toBeUndefined();
    expect(asResult(["ok",],),).toBeUndefined();
  });
});

describe("filesErrorStatus", () => {
  it("maps an escape refusal to 400", () => {
    expect(filesErrorStatus({ kind: "escape", },),).toBe(400,);
  });

  it("maps missing run/sandbox/target refusals to 404", () => {
    expect(filesErrorStatus({ kind: "no-run", },),).toBe(404,);
    expect(filesErrorStatus({ kind: "no-sandbox", },),).toBe(404,);
    expect(filesErrorStatus({ kind: "not-found", },),).toBe(404,);
  });

  it("maps an io failure to 500", () => {
    expect(filesErrorStatus({ kind: "io", message: "disk failed", },),).toBe(500,);
  });
});
