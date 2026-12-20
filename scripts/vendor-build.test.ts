// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { appTmpBase, } from "../src/test-utils/tmp-root";
import { type CommandRunner, planBuild, resolveSource, runBuild, } from "./vendor-build.js";
import { parseManifest, } from "./vendor.js";

// RESOURCE CONTRACT: every test owns a fresh repo root and a uniquely named
// temp build root; teardown removes both. All commands are recorded, never run.

const roots: string[] = [];
const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of roots.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
  for (const dir of tempRoots.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
},);

function root(label: string,): string {
  const dir = mkdtempSync(join(tmpdir(), `vendor-build-repo-${label}-`,),);
  roots.push(dir,);
  return dir;
}

function sourcesFor(name: string,): ReturnType<typeof parseManifest> {
  return parseManifest(
    `[vendor.${name}]\nurl = "https://example.test/llama.git"\nrev = "f849095365d5ac1f560886a4e6574531d559e96f"\n`,
  );
}

function recorder(calls: string[][],): CommandRunner {
  return (argv,) => {
    calls.push([...argv,],);
  };
}

function planFor(label: string, name: string, platform?: NodeJS.Platform,) {
  const plan = planBuild(root(label,), sourcesFor(name,), { name, platform, },);
  tempRoots.push(join(appTmpBase("vendor",), name,),);
  return plan;
}

function stage(
  plan: ReturnType<typeof planFor>,
  binary: string,
  libs: Record<string, string>,
  libDir = "lib64",
): void {
  const bin = join(plan.stagingDir, "bin",);
  mkdirSync(bin, { recursive: true, },);
  writeFileSync(join(bin, binary,), "binary",);
  for (const [file, text,] of Object.entries(libs,)) {
    const dir = join(plan.stagingDir, libDir,);
    mkdirSync(dir, { recursive: true, },);
    writeFileSync(join(dir, file,), text,);
  }
}

describe("vendor build planning", () => {
  test("manifest lookup defaults to the sole llama.cpp source and refuses bad names", () => {
    const sources = parseManifest(
      '[vendor.llama-cpp-atomic]\nurl = "https://example.test/a.git"\nrev = "f849095365d5ac1f560886a4e6574531d559e96f"\n' +
        '[vendor.comfyui]\nurl = "https://example.test/c.git"\nrev = "8a9074ff682b60f1642aed3e9fd488f21cb4883c"\n',
    );
    expect(resolveSource(sources,),).toBe(sources[0],);
    expect(resolveSource(sources, "comfyui",),).toBe(sources[1],);
    expect(() => resolveSource(sources, "nope",)).toThrow(/unknown vendor/,);
    expect(() => resolveSource(sources, "../evil",)).toThrow(/unknown vendor/,);
    const two = parseManifest(
      sourcesFor("llama-cpp",).length > 0
        ? '[vendor.llama-cpp]\nurl = "https://example.test/a.git"\nrev = "f849095365d5ac1f560886a4e6574531d559e96f"\n' +
          '[vendor.llama-cpp-atomic]\nurl = "https://example.test/b.git"\nrev = "8a9074ff682b60f1642aed3e9fd488f21cb4883c"\n'
        : "",
    );
    expect(() => resolveSource(two,)).toThrow(/cannot pick a default/,);
  });

  test("build-path parse skips built-pin selection when the host has no pin", () => {
    const foreign = process.platform === "linux" ? "darwin" : "linux";
    const text = [
      "[vendor.llama-swap]",
      'url = "https://example.test/llama-swap.git"',
      'rev = "f849095365d5ac1f560886a4e6574531d559e96f"',
      "[[vendor.llama-swap.built]]",
      `os = "${foreign}"`,
      'arch = "x64"',
      'url = "https://example.test/llama-swap.tar.gz"',
      `sha256 = "${"b".repeat(64,)}"`,
      'files = [["llama-swap", "bin/llama-swap"]]',
      "",
    ].join("\n",);
    expect(() => parseManifest(text,)).toThrow(/no pin for/,);
    const sources = parseManifest(text, null,);
    expect(sources,).toHaveLength(1,);
    expect(sources[0]!.name,).toBe("llama-swap",);
    expect(sources[0]!.url,).toBe("https://example.test/llama-swap.git",);
    expect(sources[0]!.rev,).toBe("f849095365d5ac1f560886a4e6574531d559e96f",);
    expect(sources[0]!.built,).toBeUndefined();
  });

  test("per-platform backend default, rpath and sample flags", () => {
    const cases = [
      { platform: "linux" as NodeJS.Platform, backend: "vulkan", rpath: "$ORIGIN:$ORIGIN/../lib64", },
      { platform: "win32" as NodeJS.Platform, backend: "vulkan", rpath: undefined, },
      { platform: "darwin" as NodeJS.Platform, backend: "metal", rpath: "@loader_path:@loader_path/../lib64", },
    ];
    for (const { platform, backend, rpath, } of cases) {
      const plan = planFor(`flags-${platform}`, `llama-cpp-atomic-${platform}`, platform,);
      expect(plan.backend as string,).toBe(backend,);
      expect(plan.argv[0],).toContain(`-DGGML_${backend.toUpperCase()}=ON`,);
      for (
        const flag of [
          "-DGGML_BACKEND_DL=OFF",
          "-DLLAMA_BUILD_UI=OFF",
          "-DLLAMA_BUILD_EXAMPLES=OFF",
          "-DGGML_NATIVE=ON",
          "-DGGML_LTO=ON",
          "-DLLAMA_BUILD_TESTS=OFF",
          "-DBUILD_SHARED_LIBS=ON",
          "-DCMAKE_BUILD_TYPE=Release",
        ]
      ) { expect(plan.argv[0],).toContain(flag,); }
      expect(plan.argv[0],).toContain(`-DCMAKE_INSTALL_PREFIX=${plan.stagingDir}`,);
      if (rpath === undefined) {
        expect(plan.argv[0]!.some((arg,) => arg.startsWith("-DCMAKE_INSTALL_RPATH",)),).toBe(false,);
      } else { expect(plan.argv[0],).toContain(`-DCMAKE_INSTALL_RPATH=${rpath}`,); }
      expect(plan.argv[1],).toEqual(["cmake", "--build", plan.buildDir, "--config", "Release", "--parallel",],);
      expect(plan.argv[2],).toEqual(["cmake", "--install", plan.buildDir,],);
      expect(plan.buildDir.startsWith(join(appTmpBase("vendor",), plan.name,),),).toBe(true,);
      expect(plan.stagingDir.startsWith(join(appTmpBase("vendor",), plan.name,),),).toBe(true,);
      expect(plan.sourceDir,).toBe(join(plan.targetDir,),);
      expect(plan.targetBinary,).toBe(
        join(plan.targetDir, "bin", platform === "win32" ? "llama-server.exe" : "llama-server",),
      );
    }
  });

  test("cpu override disables both GPU backends", () => {
    const plan = planBuild(root("cpu",), sourcesFor("llama-cpp-atomic-cpu",), {
      name: "llama-cpp-atomic-cpu",
      backend: "cpu",
      platform: "linux",
    },);
    expect(plan.backend,).toBe("cpu",);
    expect(plan.argv[0],).toContain("-DGGML_VULKAN=OFF",);
    expect(plan.argv[0],).toContain("-DGGML_METAL=OFF",);
    expect(() => planBuild(root("bad-backend",), sourcesFor("demo",), { name: "demo", backend: "cuda" as "cpu", },))
      .toThrow(/invalid backend/,);
  });

  test("dry run creates nothing and spawns nothing", () => {
    const plan = planFor("dry", "llama-cpp-atomic-dry", "linux",);
    expect(existsSync(plan.buildDir,),).toBe(false,);
    const calls: string[][] = [];
    const result = runBuild(plan, recorder(calls,), true,);
    expect(result.status,).toBe("planned",);
    expect(result.checkout,).toBe("missing",);
    expect(result.argv,).toEqual(plan.argv.map((argv,) => [...argv,]),);
    expect(calls,).toHaveLength(0,);
    expect(existsSync(plan.buildDir,),).toBe(false,);
    expect(existsSync(plan.stagingDir,),).toBe(false,);
    expect(existsSync(join(plan.targetDir,),),).toBe(false,);
  });

  test("missing checkout refuses before spawning", () => {
    const plan = planFor("missing", "llama-cpp-atomic-missing", "linux",);
    const calls: string[][] = [];
    expect(() => runBuild(plan, recorder(calls,),)).toThrow(/checkout missing/,);
    expect(calls,).toHaveLength(0,);
    expect(existsSync(plan.buildDir,),).toBe(false,);
  });

  test("missing installed binary is refused", () => {
    const plan = planFor("nobin", "llama-cpp-atomic-nobin", "linux",);
    mkdirSync(plan.sourceDir, { recursive: true, },);
    const calls: string[][] = [];
    expect(() => runBuild(plan, recorder(calls,),)).toThrow(/installed binary not found/,);
    expect(calls,).toHaveLength(3,);
    expect(existsSync(join(plan.targetBinDir,),),).toBe(false,);
  });

  test("success copies only the binary and shared libs, no build tree", () => {
    const plan = planFor("ok", "llama-cpp-atomic-ok", "linux",);
    mkdirSync(plan.sourceDir, { recursive: true, },);
    const calls: string[][] = [];
    const result = runBuild(plan, (argv,) => {
      calls.push([...argv,],);
      stage(plan, "llama-server", {
        "libllama.so": "lib",
        "libggml.so.1": "lib",
        "libunused.a": "static",
        "llama.pc": "pkg",
      },);
    },);
    expect(result.status,).toBe("built",);
    expect(calls,).toEqual(plan.argv.map((argv,) => [...argv,]),);
    expect(readFileSync(plan.targetBinary, "utf8",),).toBe("binary",);
    expect(lstatSync(plan.targetBinary,).isSymbolicLink(),).toBe(false,);
    expect(existsSync(join(plan.targetDir, "lib64", "libllama.so",),),).toBe(true,);
    expect(existsSync(join(plan.targetDir, "lib64", "libggml.so.1",),),).toBe(true,);
    expect(existsSync(join(plan.targetDir, "lib64", "libunused.a",),),).toBe(false,);
    expect(existsSync(join(plan.targetDir, "lib64", "llama.pc",),),).toBe(false,);
    expect(existsSync(join(plan.targetDir, "CMakeCache.txt",),),).toBe(false,);
    expect(existsSync(join(plan.targetDir, "build",),),).toBe(false,);
  });

  test("windows keeps DLLs beside the exe", () => {
    const plan = planFor("win", "llama-cpp-atomic-win", "win32",);
    mkdirSync(plan.sourceDir, { recursive: true, },);
    runBuild(plan, () => {
      stage(plan, "llama-server.exe", { "ggml.dll": "dll", }, "lib",);
    },);
    expect(existsSync(join(plan.targetBinDir, "llama-server.exe",),),).toBe(true,);
    expect(existsSync(join(plan.targetBinDir, "ggml.dll",),),).toBe(true,);
    expect(existsSync(join(plan.targetDir, "lib64",),),).toBe(false,);
  });
});
