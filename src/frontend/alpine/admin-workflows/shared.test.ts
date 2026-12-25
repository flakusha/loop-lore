// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { readJsonField, workflowErrors, } from "./shared";

function jsonResponse(body: unknown,): Response {
  return new Response(JSON.stringify(body,), { headers: { "content-type": "application/json", }, },);
}

describe("readJsonField", () => {
  test("returns undefined without touching errors for blank input", () => {
    const errors: string[] = [];
    expect(readJsonField("", "Graph", errors,),).toBeUndefined();
    expect(readJsonField("  \n\t ", "Graph", errors,),).toBeUndefined();
    expect(errors,).toEqual([],);
  });

  test("returns the parsed JSON value for valid input", () => {
    const errors: string[] = [];
    expect(readJsonField('{"nodes":[]}', "Graph", errors,),).toEqual({ nodes: [], },);
    expect(readJsonField("null", "Graph", errors,),).toBeNull();
    expect(errors,).toEqual([],);
  });

  test("records a labelled error and returns undefined for invalid JSON", () => {
    const errors: string[] = [];
    expect(readJsonField("{not json", "Workflow file", errors,),).toBeUndefined();
    expect(errors.length,).toBe(1,);
    expect(errors[0],).toMatch(/^Workflow file: not valid JSON — /,);
  });
});

describe("workflowErrors", () => {
  test("splits the joined ingest error list back into trimmed entries", async () => {
    const res = jsonResponse({ error: "node 1 invalid; node 2 missing;  ", },);
    expect(await workflowErrors(res, "Workflow rejected",),).toEqual(["node 1 invalid", "node 2 missing",],);
  });

  test("falls back when the body has no usable error string", async () => {
    expect(await workflowErrors(jsonResponse({ error: 42, },), "Fallback",),).toEqual(["Fallback",],);
    expect(await workflowErrors(jsonResponse({ error: "   ", },), "Fallback",),).toEqual(["Fallback",],);
    expect(await workflowErrors(jsonResponse([],), "Fallback",),).toEqual(["Fallback",],);
    expect(await workflowErrors(new Response("not json",), "Fallback",),).toEqual(["Fallback",],);
  });
});
