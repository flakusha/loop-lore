// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { createLogger, } from "../logger";
import { setHarnessFetch, } from "./harness-client";
import { harnessRunFile, harnessRunFiles, } from "./harness-files";

createLogger({ level: "error", },);

const originalFetch = globalThis.fetch;
const originalBase = process.env.LOOP_LORE_API_BASE_URL;

afterEach(() => {
  setHarnessFetch(originalFetch,);
  if (originalBase === undefined) { delete process.env.LOOP_LORE_API_BASE_URL; }
  else { process.env.LOOP_LORE_API_BASE_URL = originalBase; }
},);

describe("harness-files wrappers", () => {
  it("calls the sandbox listing and file-read routes with encoded paths", async () => {
    const urls: string[] = [];
    process.env.LOOP_LORE_API_BASE_URL = "http://harness.test";
    setHarnessFetch(
      (async (input: string | URL | Request,) => {
        urls.push(String(input,),);
        return new Response(JSON.stringify({ root: "tree/x", path: "", entries: [], },), { status: 200, },);
      }) as typeof fetch,
    );

    expect((await harnessRunFiles({ runId: "run 1", token: "t", },)).ok,).toBe(true,);
    expect((await harnessRunFiles({ runId: "run 1", path: "a/b.txt", token: "t", },)).ok,).toBe(true,);
    expect((await harnessRunFile({ runId: "run 1", path: "a/b.txt", token: "t", },)).ok,).toBe(true,);
    expect(urls,).toEqual([
      "http://harness.test/api/v1/harness/runs/run%201/files",
      "http://harness.test/api/v1/harness/runs/run%201/files?path=a%2Fb.txt",
      "http://harness.test/api/v1/harness/runs/run%201/file?path=a%2Fb.txt",
    ],);
  });
});
