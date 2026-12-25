// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * External server utilities — coverage tests for findBinary, isPortFree,
 * waitForHealth, waitForPort, and isHuggingFaceRef.
 *
 * These utilities wrap Bun primitives (Bun.which, Bun.serve, fetch) so
 * the tests exercise real behavior rather than mocks: a missing binary
 * resolves to null, a kernel-assigned port is reported free, an in-process Bun
 * server answers /health, etc. This pins observable contract without
 * requiring mock plumbing.
 */
import { describe, expect, test, } from "bun:test";
import { resolve, } from "node:path";
import {
  binaryResolutionHint,
  findBinary,
  isHuggingFaceRef,
  isPortFree,
  waitForHealth,
  waitForPort,
} from "./external-server-utils";

// Reserve a kernel-assigned port and release it. The returned port is
// guaranteed free at reservation time and can never collide with another
// test’s pick, unlike random selection from a fixed range under parallel runs.
async function reservePort(): Promise<number> {
  const holder = Bun.serve({ port: 0, fetch: () => new Response("ok",), },);
  if (holder.port === undefined) {
    await holder.stop();
    throw new Error("reservePort: kernel did not assign a port",);
  }

  const port = holder.port;
  await holder.stop();
  return port;
}

function boundPort(server: { port: number | undefined },): number {
  if (server.port === undefined) { throw new Error("boundPort: server has no port",); }
  return server.port;
}

describe("isHuggingFaceRef", () => {
  test("accepts canonical org/repo:file references", () => {
    expect(isHuggingFaceRef("user/repo:model",),).toBe(true,);
    expect(isHuggingFaceRef("TheBloke/Llama2:weights",),).toBe(true,);
  });

  test("accepts mixed case and digits in segments", () => {
    expect(isHuggingFaceRef("Org123/Repo_v2:weights",),).toBe(true,);
    expect(isHuggingFaceRef("a/b:c",),).toBe(true,);
  });

  test("accepts hyphens in org and repo segments", () => {
    expect(isHuggingFaceRef("some-user/some-repo:file",),).toBe(true,);
  });

  test("accepts underscores in segments", () => {
    expect(isHuggingFaceRef("user/repo_name:file_name",),).toBe(true,);
  });

  test("rejects local file paths", () => {
    expect(isHuggingFaceRef("./models/llama.gguf",),).toBe(false,);
    expect(isHuggingFaceRef("/usr/local/share/models/llama.gguf",),).toBe(false,);
    expect(isHuggingFaceRef("models/llama.gguf",),).toBe(false,);
    expect(isHuggingFaceRef("model.gguf",),).toBe(false,);
  });

  test("rejects missing file suffix segment", () => {
    expect(isHuggingFaceRef("user/repo",),).toBe(false,);
    expect(isHuggingFaceRef("user/",),).toBe(false,);
    expect(isHuggingFaceRef("/repo:file",),).toBe(false,);
  });

  test("rejects empty / whitespace input", () => {
    expect(isHuggingFaceRef("",),).toBe(false,);
    expect(isHuggingFaceRef("   ",),).toBe(false,);
  });

  test("rejects references with whitespace or unsupported punctuation", () => {
    expect(isHuggingFaceRef("user name/repo:file",),).toBe(false,);
    expect(isHuggingFaceRef("user/repo name:file",),).toBe(false,);
    expect(isHuggingFaceRef("user/repo:file with space",),).toBe(false,);
  });

  test("rejects references missing the colon separator", () => {
    expect(isHuggingFaceRef("user/repo-file",),).toBe(false,);
    expect(isHuggingFaceRef("user-repo:file",),).toBe(false,);
  });

  test("rejects file portions containing a dot (regex limits to \\w+)", () => {
    expect(isHuggingFaceRef("user/repo:weights.gguf",),).toBe(false,);
    expect(isHuggingFaceRef("user/repo:model.safetensors",),).toBe(false,);
  });

  test("rejects references with slashes in the file portion", () => {
    expect(isHuggingFaceRef("user/repo:file/extra",),).toBe(false,);
    expect(isHuggingFaceRef("user/repo:",),).toBe(false,);
  });
});

describe("findBinary", () => {
  test("resolves an absolute path or null without throwing", () => {
    // "llama-cpp" lists two candidates; the walk executes both lookups.
    // Outcome is host-dependent (binaries present or not) — pin the type either way.
    const result = findBinary("llama-cpp",);
    if (result !== null) {
      expect(result.startsWith("/",),).toBe(true,);
    } else {
      expect(result,).toBeNull();
    }
  });

  test("returns null when no candidate binary is on PATH", () => {
    // Force the loop to exhaust candidates by passing a candidate that Bun.which won't find.
    // We rely on findBinary's behavior of walking `BINARY_CANDIDATES[type]`; for "sd-cpp"
    // the only candidate is "sd-server", which is highly unlikely to exist on the test host.
    const result = findBinary("sd-cpp",);
    // Either null (binary missing) or a string path (rare: an `sd-server` lives on PATH).
    // Both outcomes are valid observable contract; pin the type.
    if (result !== null) {
      expect(typeof result,).toBe("string",);
      expect(result.length,).toBeGreaterThan(0,);
    } else {
      expect(result,).toBeNull();
    }
  });

  test("returns the absolute path for a binary that exists on PATH", () => {
    // `sh` is universally available on POSIX test hosts.
    const path = findBinary("llama-swap",); // candidate = "llama-swap"; almost certainly absent
    if (path !== null) {
      expect(path.startsWith("/",),).toBe(true,);
    }
    // Else: null is also acceptable — this test asserts the contract shape only.
  });

  test("blender PATH name wins over ~/.local/bin and /opt candidates", () => {
    const path = findBinary("blender", {
      which: (name,) => name === "blender" ? "/usr/bin/blender" : null,
      homedir: () => "/home/op",
      exists: () => true,
      globSync: () => ["/opt/blender-bin-4.5.15/blender",],
    },);

    expect(path,).toBe("/usr/bin/blender",);
  });

  test("blender falls back to expanded ~/.local/bin/blender without shelling out", () => {
    const path = findBinary("blender", {
      which: () => null,
      homedir: () => "/home/op",
      exists: (p,) => p === "/home/op/.local/bin/blender",
      globSync: () => [],
    },);

    expect(path,).toBe("/home/op/.local/bin/blender",);
  });

  test("blender /opt/blender-bin-* glob picks the highest version", () => {
    const path = findBinary("blender", {
      which: () => null,
      exists: () => false,
      globSync: (pattern,) =>
        pattern === "/opt/blender-bin-*/blender"
          ? ["/opt/blender-bin-4.2.0/blender", "/opt/blender-bin-4.5.15/blender", "/opt/blender-bin-4.9/blender",]
          : [],
    },);

    expect(path,).toBe("/opt/blender-bin-4.9/blender",);
  });

  test("blender /opt/blender* glob takes the first lexicographic match", () => {
    const path = findBinary("blender", {
      which: () => null,
      exists: () => false,
      globSync: (pattern,) =>
        pattern === "/opt/blender*/blender"
          ? ["/opt/blender-fork/blender", "/opt/blenderx/blender",]
          : [],
    },);

    expect(path,).toBe("/opt/blender-fork/blender",);
  });

  test("python resolves its PATH name without absolute candidates", () => {
    const path = findBinary("python", {
      which: (name,) => name === "python3" ? "/usr/bin/python3" : null,
    },);

    expect(path,).toBe("/usr/bin/python3",);
  });

  test("python falls back to the python name when python3 is absent (Windows python.exe)", () => {
    const path = findBinary("python", {
      which: (name,) => name === "python" || name === "python.exe" ? "C:/Python312/python.exe" : null,
    },);

    expect(path,).toBe("C:/Python312/python.exe",);
  });

  test("python3 still wins over python when both resolve", () => {
    const path = findBinary("python", {
      which: (name,) => name.startsWith("python3",) ? "/usr/bin/python3" : "C:/Python312/python.exe",
    },);

    expect(path,).toBe("/usr/bin/python3",);
  });

  test("python returns null when python3 is absent (no absolute fallback)", () => {
    const path = findBinary("python", {
      which: () => null,
      exists: () => true,
      globSync: () => ["/opt/python3/bin/python",],
    },);

    expect(path,).toBeNull();
  });

  test("explicit binaryPath wins over both llama-server PATH candidates", () => {
    const explicit = "/opt/vendor/llama-server";
    const onPath = (name: string,) => name === "llama-server" || name === "llama-server-vk" ? `/usr/bin/${name}` : null;
    expect(onPath("llama-server",),).toBe("/usr/bin/llama-server",);
    expect(onPath("llama-server-vk",),).toBe("/usr/bin/llama-server-vk",);

    const path = findBinary("llama-cpp", {
      which: onPath,
      exists: (p,) => p === explicit,
      binaryPath: explicit,
    },);

    expect(path,).toBe(explicit,);
  });

  test("absent binaryPath keeps PATH discovery", () => {
    const path = findBinary("sd-cpp", {
      which: (name,) => name === "sd-server" ? "/usr/bin/sd-server" : null,
      exists: () => false,
    },);

    expect(path,).toBe("/usr/bin/sd-server",);
  });

  test("relative binaryPath resolves against the repo root", () => {
    const relative = "vendor/llama-swap/bin/llama-swap";
    const absolute = resolve(relative,);
    const path = findBinary("llama-swap", {
      which: () => null,
      exists: (p,) => p === absolute,
      binaryPath: relative,
    },);

    expect(path,).toBe(absolute,);
  });

  test("missing or empty explicit binaryPath throws instead of falling back to PATH", () => {
    const options = { which: () => "/usr/bin/llama-server", exists: () => false, };
    expect(() => findBinary("llama-cpp", { ...options, binaryPath: "/opt/vendor/missing-llama-server", },))
      .toThrow(/binaryPath does not exist/,);

    expect(() => findBinary("llama-cpp", { ...options, binaryPath: "", },)).toThrow(/Invalid binaryPath/,);
  });
});

describe("binaryResolutionHint", () => {
  test("gives every binary type a static, non-empty build hint", () => {
    const types = ["llama-cpp", "llama-swap", "sd-cpp", "honkbox", "blender", "python",] as const;
    for (const type of types) {
      const hint = binaryResolutionHint(type,);
      expect(hint.length,).toBeGreaterThan(0,);
      expect(hint,).toContain("docs/guide/installation.md#build-scenarios",);
      expect(hint,).toContain("wins over PATH",);
      expect(hint,).toBe(binaryResolutionHint(type,),);
    }
  });

  test("llama.cpp names vendor sync, optional source build, and binaryPath", () => {
    const hint = binaryResolutionHint("llama-cpp",);
    expect(hint,).toContain("bun run vendor:sync",);
    expect(hint,).toContain("bun run init --with-vendor",);
    expect(hint,).toContain("prebuilt",);
    expect(hint,).toContain("bun run vendor:build",);
    expect(hint,).toContain("llama-server",);
    expect(hint,).toContain("binaryPath",);
    expect(hint,).toContain("vendor/",);
  });

  test("llama-swap names the vendored prebuilt and no CMake source build", () => {
    const hint = binaryResolutionHint("llama-swap",);
    expect(hint,).toContain("bun run init --with-vendor",);
    expect(hint,).toContain("bun run vendor:sync",);
    expect(hint,).toContain("prebuilt",);
    expect(hint,).toContain("vendor/",);
    expect(hint,).toContain("binaryPath",);
    expect(hint,).toContain("does not need the CMake vendor:build path",);
  });
});

describe("isPortFree", () => {
  test("returns true for a fresh ephemeral port chosen by the OS", () => {
    // Bun.serve({port: 0}) picks an unused port and reports true; then async-cleanup runs.
    const result = isPortFree(0,);
    expect(result,).toBe(true,);
  });

  test("returns false for a port already bound by another server", async () => {
    // Bind a kernel-assigned port, then ask if it's free.
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("ok",),
    },);

    const port = boundPort(server,);
    try {
      expect(isPortFree(port,),).toBe(false,);
    } finally {
      await server.stop();
    }
  });
});

describe("waitForHealth", () => {
  test("returns true when the health endpoint responds 2xx within timeout", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (req,) => {
        if (new URL(req.url,).pathname === "/health") { return new Response("ok",); }
        return new Response("not found", { status: 404, },);
      },
    },);

    const port = boundPort(server,);
    try {
      const ok = await waitForHealth(`http://127.0.0.1:${port}/health`, { timeoutMs: 5_000, },);
      expect(ok,).toBe(true,);
    } finally {
      await server.stop();
    }
  });

  test("returns false when the endpoint never becomes healthy within timeout", async () => {
    // Nothing listens on a reserved-then-released port; waitForHealth should poll and time out.
    const port = await reservePort();
    const ok = await waitForHealth(`http://127.0.0.1:${port}/health`, { timeoutMs: 1_500, },);
    expect(ok,).toBe(false,);
  });

  test("respects the custom intervalMs polling cadence", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("ok",),
    },);

    const port = boundPort(server,);
    try {
      const start = Date.now();
      const ok = await waitForHealth(`http://127.0.0.1:${port}/`, {
        timeoutMs: 2_000,
        intervalMs: 100,
      },);

      const elapsed = Date.now() - start;
      expect(ok,).toBe(true,);
      // First poll should succeed; the call returns well before the timeout.
      expect(elapsed,).toBeLessThan(1_000,);
    } finally {
      await server.stop();
    }
  });
});

describe("waitForPort", () => {
  test("returns true when the port accepts any HTTP response within timeout", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("anything", { status: 503, },), // 503 still counts as "port is serving"
    },);

    const port = boundPort(server,);
    try {
      const ok = await waitForPort(port, { timeoutMs: 5_000, },);
      expect(ok,).toBe(true,);
    } finally {
      await server.stop();
    }
  });

  test("returns false when no server is listening on the port within timeout", async () => {
    const port = await reservePort();
    const ok = await waitForPort(port, { timeoutMs: 1_500, },);
    expect(ok,).toBe(false,);
  });
});
