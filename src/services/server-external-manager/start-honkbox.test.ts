// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/services/server-external-manager/start-honkbox.test.ts — honkbox spawn
// path: binary missing → null; port busy → null; health timeout → kill + null;
// success pushes the instance with `serve --port --host` argv.

import { afterAll, beforeEach, expect, mock, test, } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { join, sep, } from "node:path";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import * as realExternalServerUtils from "../external-server-utils";
import { startHonkbox, } from "./start-honkbox";
import type { HonkboxOptions, ServerExternalHost, } from "./types";

let noBinary = "";
let portFree = true;
let healthOk = true;
let stubOverride: string | null = null;
const findBinaryCalls: Array<{ type: string; options?: { binaryPath?: string } }> = [];

// Value-snapshot BEFORE mock.module: bun rewrites the namespace's live bindings
// when a mock registers, so restoring from the bare namespace would hand later
// files the stub instead of the real module.
const REAL_EXTERNAL_SERVER_UTILS: Record<string, unknown> = { ...realExternalServerUtils, };

mock.module("../external-server-utils", () => ({
  BINARY_CANDIDATES: {
    "llama-cpp": ["llama-server",],
    "llama-swap": ["llama-swap",],
    "sd-cpp": ["sd-server",],
    honkbox: ["honkbox",],
  },
  binaryResolutionHint: (type: string,) => `hint:${type}`,
  findBinary: mock((type: string, options?: { binaryPath?: string },) => {
    findBinaryCalls.push({ type, options, },);
    return type === noBinary ? null : (stubOverride ?? stubPath);
  },),
  isPortFree: mock(async (_port: number,) => portFree),
  waitForHealth: mock(async (_url: string, _opts: unknown,) => healthOk),
  waitForPort: mock(async (_port: number, _opts: unknown,) => true),
}),);

// Bun's mock.module is process-global: restore the real module in afterAll so
// the stub cannot leak into later files in a shared-process run.
afterAll(() => {
  mock.module("../external-server-utils", () => ({ ...REAL_EXTERNAL_SERVER_UTILS, }),);
  rmSync(stubDir, { recursive: true, force: true, },);
},);

const warn = mock((..._args: unknown[]) => {},);

// Stub honkbox: records argv (JSON) and serves GET on the --port it received.
// One unique leaf under the shared honkbox temp bucket: parallel runs never
// race on a fixed shared name, and the whole dir is removed in afterAll.
const stubDir = mkdtempSync(join(appTmpRoot("honkbox",), "honkbox-stub-",),);
const argsOut = join(stubDir, "honkbox-stub-args.json",);
const envOut = join(stubDir, "honkbox-stub-env.json",);
const stubPath = join(stubDir, "honkbox-stub.mjs",);
const stubSrc = `#!${process.execPath}\n` +
  `const fs=require("node:fs");\n` +
  `const a=process.argv.slice(2);const g=(f)=>{const i=a.indexOf(f);return i<0?null:a[i+1]};\n` +
  `fs.writeFileSync(${JSON.stringify(argsOut,)}, JSON.stringify(a,), "utf8",);\n` +
  `fs.writeFileSync(${
    JSON.stringify(envOut,)
  }, JSON.stringify({honkboxApiKey:process.env.HONKBOX_API_KEY??null}), "utf8",);\n` +
  `Bun.serve({port:Number(g("--port"),),hostname:g("--host",)||"127.0.0.1",fetch:()=>new Response("OK",)},);\n` +
  `await new Promise(()=>{});\n`;

writeFileSync(stubPath, stubSrc, { encoding: "utf8", mode: 0o755, },);

// Phase stub: /ready advertises a phase; /health stays down (the mocked
// waitForHealth is forced false) so only the phase path can succeed.
const phaseStubPath = join(stubDir, "honkbox-phase-stub.mjs",);
const phaseStubSrc = `#!${process.execPath}\n` +
  `const a=process.argv.slice(2);const g=(f)=>{const i=a.indexOf(f);return i<0?null:a[i+1]};\n` +
  `Bun.serve({port:Number(g("--port"),),hostname:g("--host",)||"127.0.0.1",fetch:(req)=>{const u=new URL(req.url,);return u.pathname==="/ready"?Response.json({phase:"serving"},):new Response("down",{status:503,},);},},);\n` +
  `await new Promise(()=>{});\n`;

writeFileSync(phaseStubPath, phaseStubSrc, { encoding: "utf8", mode: 0o755, },);

// Exit stub: /ready stuck at scanning, then the process exits code 3.
const exitStubPath = join(stubDir, "honkbox-exit-stub.mjs",);
const exitStubSrc = `#!${process.execPath}\n` +
  `const a=process.argv.slice(2);const g=(f)=>{const i=a.indexOf(f);return i<0?null:a[i+1]};\n` +
  `Bun.serve({port:Number(g("--port"),),hostname:g("--host",)||"127.0.0.1",fetch:()=>Response.json({phase:"scanning"},),},);\n` +
  `setTimeout(()=>process.exit(3,),300,);\n` +
  `await new Promise(()=>{});\n`;

writeFileSync(exitStubPath, exitStubSrc, { encoding: "utf8", mode: 0o755, },);

beforeEach(() => {
  noBinary = "";
  portFree = true;
  healthOk = true;
  stubOverride = null;
},);

function makeHost(): ServerExternalHost {
  const host = {
    log: { warn, info: warn, child: () => ({ debug: () => {}, warn: () => {}, info: () => {}, error: () => {}, }), },
    instances: [],
    probeTimer: null,
    PROBE_INTERVAL_MS: 30_000,
  };

  return host as unknown as ServerExternalHost;
}

/** A fresh high random port per test — parallel-safe (no fixed shared ports). */
function freshPort(): number {
  return 28000 + Math.floor(Math.random() * 10_000,);
}

async function waitForListen(port: number,): Promise<void> {
  // Integration wait against a real spawned process: poll the actual listener
  // instead of guessing one fixed delay.
  for (let i = 0; i < 200; i++) {
    const status = await fetch(`http://127.0.0.1:${port}/health`,).then((r,) => r.status, () => null,);
    if (status === 200) { return; }
    await Bun.sleep(10,);
  }

  throw new Error("stub never listened",);
}

test("startHonkbox passes the configured binaryPath to findBinary", async () => {
  const binaryPath = "/opt/honkbox/honkbox";
  const inst = await startHonkbox(makeHost(), { enabled: true, port: freshPort(), binaryPath, },);
  expect(findBinaryCalls.some((c,) => c.type === "honkbox" && c.options?.binaryPath === binaryPath),).toBe(true,);
  inst?.process.kill();
});

test("startHonkbox returns null when the binary is missing", async () => {
  noBinary = "honkbox";
  await expect(startHonkbox(makeHost(), { enabled: true, port: freshPort(), },),).resolves.toBeNull();
  expect(warn.mock.calls.some((c,) => String(c[0],).includes("not found in PATH",)),).toBe(true,);
  expect(warn.mock.calls.some((c,) => (c[1] as { hint?: string } | undefined)?.hint === "hint:honkbox"),).toBe(true,);
});

test("startHonkbox returns null when the port is busy", async () => {
  portFree = false;
  const port = freshPort();
  await expect(startHonkbox(makeHost(), { enabled: true, port, },),).resolves.toBeNull();
  expect(warn.mock.calls.some((c,) => String(c[0],).includes("Port in use",)),).toBe(true,);
});

test("startHonkbox kills the process and returns null on health timeout", async () => {
  healthOk = false;
  const port = freshPort();
  const host = makeHost();
  await expect(startHonkbox(host, { enabled: true, port, },),).resolves.toBeNull();
  expect(host.instances,).toHaveLength(0,);
  expect(warn.mock.calls.some((c,) => String(c[0],).includes("did not become ready",)),).toBe(true,);
});

test("startHonkbox pushes the instance and spawns serve --port --host on success", async () => {
  const port = freshPort();
  const host = makeHost();
  const opts: HonkboxOptions = {
    enabled: true,
    port,
    host: "127.0.0.1",
    configPath: "~/honkbox/config.toml",
    dataDir: "~/honkbox-data",
    envFile: "~/honkbox.env",
    llmBackend: "llama-server",
    extraArgs: ["--log-level", "debug",],
  };

  const inst = await startHonkbox(host, opts,);
  expect(inst,).not.toBeNull();
  expect(inst?.type,).toBe("honkbox",);
  expect(inst?.port,).toBe(port,);
  expect(host.instances,).toHaveLength(1,);
  expect(inst?.launch,).toEqual({ kind: "honkbox", opts, },);
  expect(inst?.process.exitCode,).toBeNull();

  await waitForListen(port,);
  expect(argsOut.startsWith(`${appTmpRoot("honkbox",)}${sep}`,),).toBe(true,);
  const argv = JSON.parse(readFileSync(argsOut, "utf8",),) as string[];
  expect(argv[0],).toBe("serve",);
  expect(argv,).toContain("--port",);
  expect(argv,).toContain(String(port,),);
  expect(argv,).toContain("--host",);
  expect(argv,).toContain("127.0.0.1",);
  // configPath resolves into --config (no shell, no ~ left unexpanded).
  const cfgIdx = argv.indexOf("--config",);
  expect(cfgIdx,).toBeGreaterThan(-1,);
  expect(argv[cfgIdx + 1],).not.toContain("~",);
  // Typed knobs reach argv: --data-dir / --env-file (expanded) and --llm-backend.
  const dataIdx = argv.indexOf("--data-dir",);
  expect(dataIdx,).toBeGreaterThan(-1,);
  expect(argv[dataIdx + 1],).not.toContain("~",);
  const envIdx = argv.indexOf("--env-file",);
  expect(envIdx,).toBeGreaterThan(-1,);
  expect(argv[envIdx + 1],).not.toContain("~",);
  const llmIdx = argv.indexOf("--llm-backend",);
  expect(llmIdx,).toBeGreaterThan(-1,);
  expect(argv[llmIdx + 1],).toBe("llama-server",);

  inst?.process.kill();
});

test("startHonkbox passes the configured apiKey to the child env", async () => {
  const port = freshPort();
  const inst = await startHonkbox(makeHost(), { enabled: true, port, apiKey: "test-bearer-key", },);
  expect(inst,).not.toBeNull();
  await waitForListen(port,);
  const env = JSON.parse(readFileSync(envOut, "utf8",),) as { honkboxApiKey: string | null };
  expect(env.honkboxApiKey,).toBe("test-bearer-key",);
  inst?.process.kill();
});

test("startHonkbox warns by name when no apiKey is configured", async () => {
  const inst = await startHonkbox(makeHost(), { enabled: true, port: freshPort(), },);
  expect(inst,).not.toBeNull();
  expect(
    warn.mock.calls.some((c,) =>
      String(c[0],).includes("no apiKey",) && String(c[0],).includes("env file is not used for API auth",)
    ),
  ).toBe(true,);

  inst?.process.kill();
});

test("startHonkbox becomes ready via the /ready serving phase without /health", async () => {
  healthOk = false;
  stubOverride = phaseStubPath;
  const host = makeHost();
  const inst = await startHonkbox(host, { enabled: true, port: freshPort(), },);
  expect(inst,).not.toBeNull();
  expect(host.instances,).toHaveLength(1,);
  inst?.process.kill();
});

test("startHonkbox logs exit code and last phase when the child exits before ready", async () => {
  healthOk = false;
  stubOverride = exitStubPath;
  const host = makeHost();
  await expect(startHonkbox(host, { enabled: true, port: freshPort(), },),).resolves.toBeNull();
  expect(host.instances,).toHaveLength(0,);
  expect(
    warn.mock.calls.some((c,) =>
      String(c[0],).includes("exited before ready",) &&
      (c[1] as { exitCode?: number; lastPhase?: string } | undefined)?.lastPhase === "scanning"
    ),
  ).toBe(true,);
});
