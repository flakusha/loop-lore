// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { BINARY_CANDIDATES, } from "../external-server-utils";
import { BACKENDS, detect, preflight, } from "./index";

test("backend registry has unique ids and a resolver type for every binary backend", () => {
  expect(BACKENDS.length,).toBeGreaterThan(0,);
  expect(new Set(BACKENDS.map((entry,) => entry.id),).size,).toBe(BACKENDS.length,);
  for (const entry of BACKENDS) {
    expect(entry.installHint.length,).toBeGreaterThan(0,);
    if (entry.binaries.length === 0) {
      expect(entry.provisionMode,).not.toBe("self",);
    } else {
      const binaryType = entry.binaryType!;
      expect(entry.binaryType,).toBeDefined();
      expect(BINARY_CANDIDATES[binaryType] as readonly string[],).toContain(entry.binaries[0]!,);
    }
  }
});

test("detect reports builtin and unknown ids without probing", async () => {
  expect(await detect("sqlite",),).toBe("builtin",);
  expect(await detect("bogus" as never,),).toBe("unavailable",);
});

test("configured binaryPath wins over PATH discovery", async () => {
  const configured = "/opt/vendor/llama-server";
  let whichCalls = 0;
  const status = await detect("llama-server", {
    binaryPath: configured,
    which: () => {
      whichCalls += 1;
      return "/usr/bin/llama-server";
    },
    exists: (path,) => path === configured,
  },);

  expect(status,).toBe("found",);
  expect(whichCalls,).toBe(0,);
});

test("missing binary reports missing", async () => {
  const status = await detect("honkbox", {
    which: () => null,
    exists: () => false,
    globSync: () => [],
    homedir: () => "/tmp",
  },);

  expect(status,).toBe("missing",);
});

test("URL-adopted backend reports reachable through the injected probe", async () => {
  const seen: string[] = [];
  expect(
    await detect("comfyui", {
      probe: async (url,) => {
        seen.push(url,);
        return true;
      },
    },),
  ).toBe("reachable",);

  expect(seen,).toEqual(["http://127.0.0.1:8188/system_stats",],);
  expect(
    await detect("vllm", {
      url: "http://127.0.0.1:9000/health",
      probe: async (url,) => {
        seen.push(url,);
        return true;
      },
    },),
  ).toBe("reachable",);

  expect(seen.at(-1,),).toBe("http://127.0.0.1:9000/health",);
});

test("invalid configured binaryPath surfaces invalid-config without throwing", async () => {
  expect(
    await detect("llama-server", {
      binaryPath: "/missing/llama-server",
      exists: () => false,
      which: () => null,
    },),
  ).toBe("invalid-config",);

  expect(
    await detect("llama-server", {
      binaryPath: "",
      exists: () => true,
      which: () => null,
    },),
  ).toBe("invalid-config",);
});

test("preflight forwards per-backend config and hints only failures", async () => {
  const report = await preflight({
    which: () => null,
    exists: (path,) => path === "/opt/honkbox/honkbox",
    globSync: () => [],
    homedir: () => "/tmp",
    binaryPaths: {
      "llama-server": "/broken",
      honkbox: "/opt/honkbox/honkbox",
    },
    urls: { comfyui: "http://127.0.0.1:8188/system_stats", },
    probe: async () => true,
  },);

  const byId = new Map(report.map((row,) => [row.id, row,]),);
  expect(byId.get("sqlite",)?.status,).toBe("builtin",);
  expect(byId.get("sqlite",)?.hint,).toBeUndefined();
  expect(byId.get("honkbox",)?.status,).toBe("found",);
  expect(byId.get("honkbox",)?.hint,).toBeUndefined();
  expect(byId.get("python",)?.status,).toBe("missing",);
  expect(byId.get("blender",)?.status,).toBe("missing",);
  expect(byId.get("comfyui",)?.status,).toBe("reachable",);
  expect(byId.get("vllm",)?.status,).toBe("reachable",);
  expect(byId.get("llama-server",)?.status,).toBe("invalid-config",);
  expect(byId.get("llama-server",)?.hint,).toContain("binaryPath",);
});
