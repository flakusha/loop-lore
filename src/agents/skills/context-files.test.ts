// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Nearest-wins discovery, dedup and byte/token budget tests. */
import { describe, expect, test, } from "bun:test";
import { discoverContextFiles, } from "./context-files";
import type { SkillFs, SkillFsEntry, } from "./types";

const ROOT = "/root";

/**
 * In-memory filesystem keyed by absolute paths.
 * @param files - absolute path → text
 * @returns an injectable SkillFs
 */
function fakeFs(files: Record<string, string>,): SkillFs {
  return {
    listEntries: async (path: string,) => {
      const prefix = `${path}/`;
      const names = new Map<string, SkillFsEntry>();
      for (const key of Object.keys(files,)) {
        if (!key.startsWith(prefix,)) { continue; }
        const rest = key.slice(prefix.length,);
        const [head,] = rest.split("/",);
        if (head) { names.set(head, { name: head, isFile: !rest.includes("/",), isDirectory: rest.includes("/",), },); }
      }

      return [...names.values(),];
    },
    readText: async (path: string,) => {
      const text = files[path];
      if (text === undefined) { throw new Error(`missing ${path}`,); }
      return text;
    },
    stat: async (path: string,) => {
      const text = files[path];
      if (text === undefined) { throw new Error(`missing ${path}`,); }
      return { size: new TextEncoder().encode(text,).length, };
    },
  };
}

const NESTED = {
  "/root/AGENTS.md": "root agents",
  "/root/.cursorrules": "root cursor",
  "/root/src/AGENTS.md": "near agents",
  "/root/src/CLAUDE.md": "near claude",
  "/root/src/deep/GEMINI.md": "deep gemini",
};

describe("context file discovery", () => {
  test("nearest wins per filename from a nested target", async () => {
    const result = await discoverContextFiles({ root: ROOT, targets: ["src/deep",], fs: fakeFs(NESTED,), },);
    expect(result.files.map((file,) => file.path),).toEqual([
      "src/deep/GEMINI.md",
      "src/AGENTS.md",
      "src/CLAUDE.md",
      ".cursorrules",
    ],);

    expect(result.files.some((file,) => file.path === "AGENTS.md"),).toBe(false,);
  });

  test("the same file found from two targets is emitted once", async () => {
    const result = await discoverContextFiles({
      root: ROOT,
      targets: ["src/deep", "src",],
      fs: fakeFs(NESTED,),
    },);

    expect(new Set(result.files.map((file,) => file.path),).size,).toBe(result.files.length,);
    expect(result.files,).toHaveLength(4,);
  });

  test("identical content at different paths is deduplicated", async () => {
    const files = { ...NESTED, "/root/src/CLAUDE.md": "root cursor", };
    const result = await discoverContextFiles({ root: ROOT, targets: ["src/deep",], fs: fakeFs(files,), },);
    expect(result.files.map((file,) => file.path),).not.toContain(".cursorrules",);
    expect(result.files.map((file,) => file.path),).toContain("src/CLAUDE.md",);
  });

  test("byte budget drops later files and reports the count", async () => {
    const files = { "/root/.cursorrules": "0123456789012345", "/root/src/AGENTS.md": "abcd", };
    const result = await discoverContextFiles({
      root: ROOT,
      targets: ["src",],
      maxBytes: 8,
      maxTokens: 100,
      fs: fakeFs(files,),
    },);

    expect(result.files.map((file,) => file.path),).toEqual(["src/AGENTS.md",],);
    expect(result.bytes,).toBe(4,);
    expect(result.dropped,).toBe(1,);
  });

  test("token budget caps oversized files independently of bytes", async () => {
    const result = await discoverContextFiles({
      root: ROOT,
      targets: [".",],
      maxBytes: 10_000,
      maxTokens: 2,
      fs: fakeFs({ "/root/AGENTS.md": "abcdefghijklmnop", },),
    },);

    expect(result.files,).toEqual([],);
    expect(result.dropped,).toBe(1,);
  });

// hint: Logic changed on both sides. Requires understanding intent of each change.
  test("an oversized file is dropped without being read", async () => {
    const read: string[] = [];
    const fs: SkillFs = {
      listEntries: async (path: string,) =>
        path === ROOT ? [{ name: "AGENTS.md", isDirectory: false, isFile: true, },] : [],
      stat: async () => ({ size: 1_000_000, }),
      readText: async (path: string,) => {
        read.push(path,);
        return "x";
      },
    };

    const result = await discoverContextFiles({
      root: ROOT,
      targets: [".",],
      maxBytes: 16,
      maxTokens: 100,
      fs,
    },);

    expect(read,).toEqual([],);
    expect(result.files,).toEqual([],);
    expect(result.dropped,).toBe(1,);
  });
});
