// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/services/server-external-manager/start-comfy.test.ts — standalone
// ComfyUI auto-start lifecycle against a fake process spawner + fake health
// prober. No real ComfyUI process is ever launched.

import { beforeEach, expect, mock, test, } from "bun:test";
import { writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import {
  DEFAULT_COMFYUI_BASE_URL,
  getComfyUIAutoStartStatus,
  resetComfyUIAutoStartForTests,
  startComfyUI,
  stopComfyUIAutoStart,
} from "./start-comfy";
import type { ComfyUIOptions, ServerExternalHost, } from "./types";

let healthOk = true;
let healthTimeoutMsSeen: number | null = null;

mock.module("../external-server-utils", () => ({
  BINARY_CANDIDATES: {},
  findBinary: mock(() => null),
  isHuggingFaceRef: mock(() => false),
  isPortFree: mock(async () => true),
  waitForHealth: mock(async (_url: string, opts: { timeoutMs: number },) => {
    healthTimeoutMsSeen = opts.timeoutMs;
    return healthOk;
  },),
  waitForPort: mock(async () => true),
}),);

const log = mock((..._args: unknown[]) => {},);

// A long-lived stub "ComfyUI": sleeps forever, killed by the lifecycle.
const stubPath = join(tmpdir(), "comfyui-stub.mjs",);
writeFileSync(stubPath, "#!/usr/bin/env bun\nawait new Promise(() => {});\n", { encoding: "utf8", mode: 0o755, },);

function makeHost(): ServerExternalHost {
  return {
    log: { info: log, warn: log, error: log, debug: log, child: log, },
    instances: [],
    probeTimer: null,
    PROBE_INTERVAL_MS: 30_000,
  } as unknown as ServerExternalHost;
}

function opts(over: Partial<ComfyUIOptions> = {},): ComfyUIOptions {
  return { enabled: true, binary: process.execPath, args: [stubPath,], ...over, };
}

beforeEach(() => {
  healthOk = true;
  healthTimeoutMsSeen = null;
  resetComfyUIAutoStartForTests();
},);

test("starts when enabled: spawns, polls system_stats, pushes instance, reports ready", async () => {
  const host = makeHost();
  const inst = await startComfyUI(host, opts(),);
  expect(inst,).not.toBeNull();
  expect(inst?.type,).toBe("comfyui",);
  expect(inst?.port,).toBe(8188,);
  expect(host.instances,).toHaveLength(1,);
  expect(getComfyUIAutoStartStatus().state,).toBe("ready",);
  expect(getComfyUIAutoStartStatus().baseUrl,).toBe(DEFAULT_COMFYUI_BASE_URL,);
  expect(healthTimeoutMsSeen,).toBe(120_000,);
  expect(inst?.launch,).toEqual({ kind: "comfyui", opts: opts(), },);
  inst?.process.kill();
});

test("polls the configured baseUrl and honours the readiness timeout knob", async () => {
  const host = makeHost();
  const inst = await startComfyUI(host, opts({ baseUrl: "http://127.0.0.1:9555", readinessTimeoutMs: 5000, },),);
  expect(healthTimeoutMsSeen,).toBe(5000,);
  expect(getComfyUIAutoStartStatus().baseUrl,).toBe("http://127.0.0.1:9555",);
  inst?.process.kill();
});

test("health-wait timeout kills the process and reports failed with a reason", async () => {
  healthOk = false;
  const host = makeHost();
  const inst = await startComfyUI(host, opts({ readinessTimeoutMs: 1000, },),);
  expect(inst,).toBeNull();
  expect(host.instances,).toHaveLength(0,);
  const status = getComfyUIAutoStartStatus();
  expect(status.state,).toBe("failed",);
  expect(status.reason,).toContain("/system_stats",);
  expect(status.reason,).toContain("1000ms",);
});

test("a baseUrl without an explicit port fails closed before spawning", async () => {
  const host = makeHost();
  const inst = await startComfyUI(host, opts({ baseUrl: "http://127.0.0.1", },),);
  expect(inst,).toBeNull();
  expect(getComfyUIAutoStartStatus().state,).toBe("failed",);
  expect(getComfyUIAutoStartStatus().reason,).toContain("explicit port",);
});

test("skip when already running: a second start never double-spawns", async () => {
  const host = makeHost();
  const first = await startComfyUI(host, opts(),);
  expect(first,).not.toBeNull();
  const before = host.instances.length;
  const second = await startComfyUI(host, opts(),);
  expect(second,).toBeNull();
  expect(host.instances.length,).toBe(before,);
  expect(getComfyUIAutoStartStatus().state,).toBe("ready",);
  first?.process.kill();
  resetComfyUIAutoStartForTests();
});

test("shutdown is idempotent: a second stop with nothing running is a no-op", async () => {
  const host = makeHost();
  const inst = await startComfyUI(host, opts(),);
  expect(inst,).not.toBeNull();
  stopComfyUIAutoStart();
  expect(getComfyUIAutoStartStatus().state,).toBe("stopped",);
  stopComfyUIAutoStart();
  expect(getComfyUIAutoStartStatus().state,).toBe("stopped",);
  resetComfyUIAutoStartForTests();
});
