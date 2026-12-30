// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { existsSync, } from "node:fs";
import { mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { downloadSourceFiles, } from "./direct-download";
import { OPENFACE_HANDOFF_NOTE, OPENFACE_MANIFEST_ONLY_NOTE, } from "./openface-source";

describe("downloadSourceFiles openface guard", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "direct-download-",),);
  },);

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, },);
  },);

  it("rejects openface before fetching or creating the destination", async () => {
    const destinationDir = join(root, "nested", "dest",);
    let fetchCalls = 0;
    const fetchImpl = (() => {
      fetchCalls += 1;
      return Promise.reject(new Error("unexpected fetch",),);
    }) as unknown as typeof fetch;

    const result = await downloadSourceFiles({
      source: "openface",
      repo: "models/org/repo",
      destinationDir,
      files: [{ path: "model.safetensors", sizeBytes: 1024, },],
      fetchImpl,
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error,).toContain(OPENFACE_MANIFEST_ONLY_NOTE,);
    expect(result.error,).toContain(OPENFACE_HANDOFF_NOTE,);
    expect(result.cancelled,).toBe(false,);
    expect(result.files,).toEqual([],);
    expect(result.totalBytes,).toBe(0,);
    expect(fetchCalls,).toBe(0,);
    expect(existsSync(destinationDir,),).toBe(false,);
  });
});
