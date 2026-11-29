// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/services/server-external-manager/start-comfy.ts — standalone ComfyUI
// auto-start lifecycle. Mirrors start-llama.ts: spawn → health-wait →
// instance push, with an explicit admin-visible status (starting / ready /
// failed / stopped) instead of a silent catch.

import { spawn, } from "bun";
import { waitForHealth, } from "../external-server-utils";
import type {
  ComfyUIOptions,
  ServerExternalHost,
  ServerInstance,
} from "./types";

/** Default base URL a standalone ComfyUI answers on. */
export const DEFAULT_COMFYUI_BASE_URL = "http://127.0.0.1:8188";

/** Default readiness wait budget (matches the llama.cpp health timeout). */
const DEFAULT_READY_TIMEOUT_MS = 120_000;

/** Admin-visible lifecycle state of the auto-started standalone ComfyUI. */
export type ComfyUIAutoStartState = "starting" | "ready" | "failed" | "stopped";

/** */
export interface ComfyUIAutoStartStatus {
  readonly state: ComfyUIAutoStartState;
  readonly baseUrl: string | null;
  /** Why the launch failed (timeout expiry, port-less baseUrl, spawn error). */
  readonly reason?: string;
  readonly pid?: number;
}

let currentStatus: ComfyUIAutoStartStatus = { state: "stopped", baseUrl: null, };
let currentProcess: { kill(): void; pid: number } | null = null;

/** @returns the current admin-visible auto-start status. */
export function getComfyUIAutoStartStatus(): ComfyUIAutoStartStatus {
  return currentStatus;
}

/** Test seam: reset the module-level status/process between tests. */
export function resetComfyUIAutoStartForTests(): void {
  currentStatus = { state: "stopped", baseUrl: null, };
  currentProcess = null;
}

/**
 * Stop the auto-started ComfyUI, if one is running. Idempotent: a second
 * call with nothing running is a no-op that leaves the state `stopped`.
 * @returns {void}
 */
export function stopComfyUIAutoStart(): void {
  if (currentProcess) {
    currentProcess.kill();
    currentProcess = null;
  }

  currentStatus = { state: "stopped", baseUrl: currentStatus.baseUrl, };
}

/**
 * Resolve the effective base URL and its explicit port.
 * @param opts - the resolved auto-start config
 * @returns `{ url, port }`, or an error string when the URL is unusable
 */
function resolveBaseUrl(opts: ComfyUIOptions,): { url: string; port: number } | string {
  const raw = opts.baseUrl ?? DEFAULT_COMFYUI_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw,);
  } catch {
    return `invalid ComfyUI auto-start baseUrl: ${raw}`;
  }

  const port = Number(parsed.port,);
  if (!Number.isInteger(port,) || port <= 0 || port > 65_535) {
    return `ComfyUI auto-start baseUrl must carry an explicit port: ${raw}`;
  }

  return { url: raw.replace(/\/$/, "",), port, };
}

/**
 * Start standalone ComfyUI: spawn `binary args…`, poll
 * `GET {baseUrl}/system_stats` until ready or the readiness budget expires.
 * On timeout the process is killed and the failure is surfaced through
 * {@link getComfyUIAutoStartStatus} (never a silent catch).
 * @param host - manager runtime state (logger + instance list)
 * @param opts - the resolved `generation.autoStart.comfyui` config
 * @returns the pushed instance, or null when the launch failed
 */
export async function startComfyUI(
  host: ServerExternalHost,
  opts: ComfyUIOptions,
): Promise<ServerInstance | null> {
  // Skip when a standalone ComfyUI is already running or coming up: the
  // boot path must never double-spawn the GPU server.
  if (currentProcess !== null && currentStatus.state !== "stopped" && currentStatus.state !== "failed") {
    host.log.info("ComfyUI auto-start already running — skipping", {
      module: "server",
      baseUrl: currentStatus.baseUrl,
    },);

    return null;
  }

  const base = resolveBaseUrl(opts,);
  if (typeof base === "string") {
    currentStatus = { state: "failed", baseUrl: null, reason: base, };
    host.log.warn(base, { module: "server", },);
    return null;
  }

  currentStatus = { state: "starting", baseUrl: base.url, };
  host.log.info("Starting standalone ComfyUI", { module: "server", binary: opts.binary, baseUrl: base.url, },);

  let proc;
  try {
    proc = spawn({ cmd: [opts.binary, ...(opts.args ?? []),], stdout: "pipe", stderr: "pipe", },);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error,);
    currentStatus = { state: "failed", baseUrl: base.url, reason: `spawn failed: ${reason}`, };
    host.log.warn("ComfyUI spawn failed", { module: "server", reason, },);
    return null;
  }

  currentProcess = proc;

  const ready = await waitForHealth(`${base.url}/system_stats`, {
    timeoutMs: opts.readinessTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,
  },);

  if (!ready) {
    proc.kill();
    currentProcess = null;
    const reason = `ComfyUI did not answer ${base.url}/system_stats within ${
      String(opts.readinessTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS,)
    }ms`;

    currentStatus = { state: "failed", baseUrl: base.url, reason, pid: proc.pid, };
    host.log.warn("ComfyUI did not become ready within timeout", { module: "server", baseUrl: base.url, },);
    return null;
  }

  const instance: ServerInstance = {
    type: "comfyui",
    process: proc,
    port: base.port,
    pid: proc.pid,
    startedAt: Date.now(),
    launch: { kind: "comfyui", opts, },
  };

  host.instances.push(instance,);
  currentStatus = { state: "ready", baseUrl: base.url, pid: proc.pid, };
  host.log.info("ComfyUI ready", { module: "server", baseUrl: base.url, pid: proc.pid, },);
  return instance;
}
