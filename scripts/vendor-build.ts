// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Local-only opt-in companion build (never part of `bun run build` or CI):
//   bun scripts/vendor-build.ts [--name <name>] [--backend <vulkan|metal|cpu>] [--dry-run] [--json]
// Prebuilt binary download stays the manifest-requested default; this from-source
// /tmp build is opt-in — use it for maximum optimization, newest code, or when
// no prebuilt binary is available. Source stays in gitignored vendor/<name>
// (from `bun run vendor:sync`). CMake configure/build/install run entirely under
// the platform temp root; only the final binary and shared libs are copied into
// vendor/<name> bin/ plus lib64/. No symlinks, no PATH mutation, no network.

import { copyFileSync, existsSync, mkdirSync, readdirSync, } from "node:fs";
import { join, } from "node:path";
import { choice, flag, object, option, optional, runScript, string, withDefault, } from "../src/cli/parser";
import { appTmpBase, } from "../src/test-utils/tmp-root";
import { parseManifest, type VendorSource, } from "./vendor.js";

export type Backend = "vulkan" | "metal" | "cpu";
export type CommandRunner = (argv: string[],) => void;

export interface BuildPlan {
  name: string;
  backend: Backend;
  platform: NodeJS.Platform;
  sourceDir: string;
  buildDir: string;
  stagingDir: string;
  targetDir: string;
  targetBinDir: string;
  targetBinary: string;
  argv: [string[], string[], string[],];
}

export interface BuildResult {
  name: string;
  backend: Backend;
  status: "planned" | "built";
  checkout: "present" | "missing";
  sourceDir: string;
  buildDir: string;
  stagingDir: string;
  binary: string;
  argv: string[][];
}

export interface BuildOptions {
  name?: string;
  backend?: Backend;
  platform?: NodeJS.Platform;
}

const BACKENDS: Backend[] = ["vulkan", "metal", "cpu",];
const HEAD_FLAGS = [
  "-DGGML_BACKEND_DL=OFF",
  "-DLLAMA_BUILD_UI=OFF",
  "-DLLAMA_BUILD_EXAMPLES=OFF",
  "-DGGML_NATIVE=ON",
  "-DGGML_LTO=ON",
];
const TAIL_FLAGS = [
  "-DLLAMA_BUILD_TESTS=OFF",
  "-DBUILD_SHARED_LIBS=ON",
  "-DCMAKE_BUILD_TYPE=Release",
];

function backendFlags(backend: Backend,): string[] {
  if (backend === "vulkan") { return ["-DGGML_VULKAN=ON",]; }
  if (backend === "metal") { return ["-DGGML_METAL=ON",]; }
  return ["-DGGML_VULKAN=OFF", "-DGGML_METAL=OFF",];
}

/** Resolve the vendor, defaulting to the sole llama.cpp source in the manifest. */
export function resolveSource(sources: VendorSource[], name?: string,): VendorSource {
  const available = sources.map((source,) => source.name).join(", ",);
  if (name !== undefined) {
    const found = sources.find((source,) => source.name === name);
    if (!found) { throw new Error(`unknown vendor ${JSON.stringify(name,)} (available: ${available})`,); }
    return found;
  }
  const matches = sources.filter((source,) => /^llama[-_.]?cpp/i.test(source.name,));
  if (matches.length !== 1) {
    throw new Error(
      `cannot pick a default llama.cpp source (matches: ${
        matches.map((s,) => s.name).join(", ",) || "none"
      }; available: ${available}); pass --name`,
    );
  }
  return matches[0]!;
}

/** Pure plan: no directories, no spawning. */
export function planBuild(root: string, sources: VendorSource[], options: BuildOptions = {},): BuildPlan {
  const source = resolveSource(sources, options.name,);
  const platform = options.platform ?? process.platform;
  const backend = options.backend ?? (platform === "darwin" ? "metal" : "vulkan");
  if (!BACKENDS.includes(backend,)) {
    throw new Error(`invalid backend ${JSON.stringify(backend,)} (expected ${BACKENDS.join("|",)})`,);
  }
  const tempRoot = join(appTmpBase("vendor",), source.name,);
  const buildDir = join(tempRoot, "build",);
  const stagingDir = join(tempRoot, "install",);
  const rpath = platform === "linux"
    ? "$ORIGIN:$ORIGIN/../lib64"
    : platform === "darwin"
    ? "@loader_path:@loader_path/../lib64"
    : undefined;
  const targetDir = join(root, "vendor", source.name,);
  const targetBinDir = join(targetDir, "bin",);
  const exe = platform === "win32" ? "llama-server.exe" : "llama-server";
  const configure = [
    "cmake",
    "-S",
    targetDir,
    "-B",
    buildDir,
    ...HEAD_FLAGS,
    ...backendFlags(backend,),
    ...TAIL_FLAGS,
    ...(rpath === undefined ? [] : [`-DCMAKE_INSTALL_RPATH=${rpath}`,]),
    `-DCMAKE_INSTALL_PREFIX=${stagingDir}`,
  ];
  const build = ["cmake", "--build", buildDir, "--config", "Release", "--parallel",];
  const install = ["cmake", "--install", buildDir,];
  return {
    name: source.name,
    backend,
    platform,
    sourceDir: targetDir,
    buildDir,
    stagingDir,
    targetDir,
    targetBinDir,
    targetBinary: join(targetBinDir, exe,),
    argv: [configure, build, install,],
  };
}

export function defaultRunner(argv: string[],): void {
  const proc = Bun.spawnSync(argv, { stdio: ["ignore", "inherit", "inherit",], },);
  if (proc.exitCode !== 0) {
    throw new Error(`command failed (${proc.exitCode}): ${argv.join(" ",)}`,);
  }
}

function copyLibs(from: string, to: string, platform: NodeJS.Platform,): void {
  if (!existsSync(from,)) { return; }
  const allowed = platform === "win32"
    ? (name: string,) => name.endsWith(".dll",)
    : (name: string,) => /\.(so(\.\d+)*|dylib)$/.test(name,);
  for (const entry of readdirSync(from, { withFileTypes: true, },)) {
    if (!entry.isFile() && !entry.isSymbolicLink()) { continue; }
    if (!allowed(entry.name,)) { continue; }
    mkdirSync(to, { recursive: true, },);
    // copyFileSync follows symlinks: the destination is always a real file.
    copyFileSync(join(from, entry.name,), join(to, entry.name,),);
  }
}

/** Run the planned commands; under dryRun touches neither fs nor runner. */
export function runBuild(plan: BuildPlan, runner: CommandRunner = defaultRunner, dryRun = false,): BuildResult {
  const result: BuildResult = {
    name: plan.name,
    backend: plan.backend,
    status: dryRun ? "planned" : "built",
    checkout: existsSync(plan.sourceDir,) ? "present" : "missing",
    sourceDir: plan.sourceDir,
    buildDir: plan.buildDir,
    stagingDir: plan.stagingDir,
    binary: plan.targetBinary,
    argv: plan.argv.map((argv,) => [...argv,]),
  };
  if (dryRun) { return result; }
  if (result.checkout === "missing") {
    throw new Error(`checkout missing: ${plan.sourceDir} (run bun run vendor:sync first)`,);
  }
  mkdirSync(plan.buildDir, { recursive: true, },);
  mkdirSync(plan.stagingDir, { recursive: true, },);
  for (const argv of plan.argv) { runner(argv,); }
  const stagedBin = join(plan.stagingDir, "bin",);
  const exe = plan.platform === "win32" ? "llama-server.exe" : "llama-server";
  const stagedBinary = join(stagedBin, exe,);
  if (!existsSync(stagedBinary,)) { throw new Error(`installed binary not found: ${stagedBinary}`,); }
  mkdirSync(plan.targetBinDir, { recursive: true, },);
  copyFileSync(stagedBinary, plan.targetBinary,);
  if (plan.platform === "win32") {
    copyLibs(stagedBin, plan.targetBinDir, plan.platform,);
    copyLibs(join(plan.stagingDir, "lib",), plan.targetBinDir, plan.platform,);
  } else {
    copyLibs(join(plan.stagingDir, "lib64",), join(plan.targetDir, "lib64",), plan.platform,);
    copyLibs(join(plan.stagingDir, "lib",), join(plan.targetDir, "lib64",), plan.platform,);
  }
  return result;
}

const parser = object({
  name: optional(option("--name", string(),),),
  backend: optional(option("--backend", choice(["vulkan", "metal", "cpu",],),),),
  dryRun: withDefault(flag("--dry-run",), false,),
  json: withDefault(flag("--json",), false,),
},);

function parseArgs(argv: readonly string[],) {
  // Optique reports parse errors on stderr; keep the --json error channel on stdout.
  if (argv.includes("--json",)) {
    const exit = process.exit.bind(process,);
    process.exit = (code?: number,) => {
      if (code === 2) {
        process.stdout.write(`${JSON.stringify({ error: "invalid arguments", },)}\n`,);
      }
      return exit(code,);
    };
  }
  return runScript(parser, {
    programName: "vendor-build",
    brief: "Optional local from-source vendor build (never part of the build or CI).",
    examples: "bun scripts/vendor-build.ts [--name <name>] [--backend <vulkan|metal|cpu>] [--dry-run] [--json]",
    errorExitCode: 2,
    help: "option",
    args: argv,
  },);
}

// Importing this module for its pure helpers must not run the CLI.
if (import.meta.main) {
  const { name, backend, dryRun, json, } = parseArgs(process.argv.slice(2,),);
  try {
    const root = join(import.meta.dir, "..",);
    const manifest = await Bun.file(join(root, "vendor.manifest.toml",),).text();
    const sources = parseManifest(manifest, null,);
    const plan = planBuild(root, sources, { name, backend, },);
    const result = runBuild(plan, defaultRunner, dryRun,);
    if (json) {
      process.stdout.write(`${JSON.stringify({ data: result, },)}\n`,);
    } else if (dryRun) {
      process.stdout.write(`DRY-RUN ${result.name} (${result.backend}) checkout=${result.checkout}\n`,);
      process.stdout.write(`configure: ${JSON.stringify(plan.argv[0],)}\n`,);
      process.stdout.write(`build: ${JSON.stringify(plan.argv[1],)}\n`,);
      process.stdout.write(`install: ${JSON.stringify(plan.argv[2],)}\n`,);
      process.stdout.write(`final: ${plan.targetBinary} (shared libs in ${plan.targetDir})\n`,);
    } else {
      process.stdout.write(`BUILT ${result.name} (${result.backend}): ${plan.targetBinary}\n`,);
      process.stdout.write(
        `Hint: add ${plan.targetBinDir} to PATH, or set binaryPath in app config to ${plan.targetBinary}.\n`,
      );
    }
  } catch (error) {
    const text = `vendor-build: ERROR: ${error instanceof Error ? error.message : String(error,)}`;
    if (json) { process.stdout.write(`${JSON.stringify({ error: text, },)}\n`,); }
    else { process.stderr.write(`${text}\n`,); }
    process.exit(1,);
  }
}
