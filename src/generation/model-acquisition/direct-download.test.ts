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

describe("downloadSourceFiles hfEndpoint guard", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "direct-download-hf-",),);
  },);

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, },);
  },);

  it("allows configured loopback hfEndpoint origin", async () => {
    const calls: string[] = [];
    const body = new TextEncoder().encode("hello",);
    const fetchImpl = (async (input: string | URL | Request,) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url,);
      return new Response(body, { status: 200, headers: { "content-length": String(body.byteLength,), }, },);
    }) as unknown as typeof fetch;

    const result = await downloadSourceFiles({
      source: "huggingface",
      repo: "org/model",
      revision: "main",
      destinationDir: root,
      files: [{ path: "file.bin", },],
      fetchImpl,
      hfEndpoint: "http://127.0.0.1:8080",
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.files[0]?.state,).toBe("downloaded",);
    expect(calls[0],).toBe("http://127.0.0.1:8080/org/model/resolve/main/file.bin",);
  });

  it("rejects remote hfEndpoint origin", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request,) => {
      calls.push(String(input,),);
      return new Response("nope", { status: 200, },);
    }) as unknown as typeof fetch;

    const result = await downloadSourceFiles({
      source: "huggingface",
      repo: "org/model",
      revision: "main",
      destinationDir: root,
      files: [{ path: "file.bin", },],
      fetchImpl,
      hfEndpoint: "https://evil.example",
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error,).toContain("refusing non-HuggingFace host",);
    expect(calls.length,).toBe(0,);
  });
});
