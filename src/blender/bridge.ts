// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 400

/**
 * Local headless Blender bridge: fail-soft capability probe and serialized
 * one-shot jobs. Blender is a background process, never an MCP server and
 * never an imported `bpy` module. All argv is built here; callers cannot pass
 * raw flags. Blender is GPL: this bridge keeps a process boundary, never
 * links `bpy`, and leaves generated output ownership with the operator.
 */

// TODO(operator, 2026-12-05): honkbox owns Blender render submissions (/v1/jobs/blender).
// This module is probe/validation only: no local submission fallback, no duplicate route.

import { spawn, } from "bun";
import { createHash, } from "node:crypto";
import fs from "node:fs";
import { safeJsonParse, safeJsonStringify, } from "../utils";

/** Fixed post-kill stream grace before cancelling the drain (mirrors python bridge). */
const STREAM_GRACE_MS = 100;

export const REQUIRED_BLENDER_VERSION = "4.5.15";
export const BLENDER_STAGES = ["voxel-remesh", "quadriflow", "smart-uv", "bake", "export-glb",] as const;

export type BlenderStage = typeof BLENDER_STAGES[number];

/** What a probe learned from one Blender binary. */
export interface BlenderCapabilityInfo {
  version: string;
  stages: readonly BlenderStage[];
  supported: boolean;
}

/** Reproducible stamp attached to every outcome that reached a process. */
export interface BlenderProvenance {
  binary: string;
  version: string;
  scriptDigest: string;
  startedAt: string;
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
}

export interface BlenderProbeOptions {
  /** Path or PATH name; injectable so tests never launch Blender. */
  binary?: string;
  timeoutMs?: number;
}

export type BlenderProbeStatus = "unavailable" | "timeout" | "unsupported" | "malformed";

export type BlenderProbe =
  | { ok: true; info: BlenderCapabilityInfo; provenance: BlenderProvenance }
  | {
    ok: false;
    status: BlenderProbeStatus;
    message: string;
    info?: BlenderCapabilityInfo;
    provenance?: BlenderProvenance;
  };

/** Operator-provisioned recipe; `scriptPath` must never come from HTTP input. */
export interface BlenderJobSpec {
  scriptPath: string;
  stage: BlenderStage;
  params?: Record<string, unknown>;
  binary?: string;
  timeoutMs?: number;
  instanceId?: string;
}

export type BlenderJobResult =
  | { ok: true; stdout: string; provenance: BlenderProvenance }
  | {
    ok: false;
    status: "invalid" | "unavailable" | "timeout" | "failed";
    message: string;
    provenance?: BlenderProvenance;
  };

/**
 * Blender's operator namespaces are dynamic: `hasattr(bpy.ops.object, x)` is
 * always true, so only `dir()` membership reflects the operators that really
 * exist in the running build.
 */
export const PROBE_EXPR =
  "import bpy,json;ns=[dir(bpy.ops.object),dir(bpy.ops.uv),dir(bpy.ops.export_scene)];stages={'voxel-remesh':'voxel_remesh' in ns[0],'quadriflow':'quadriflow_remesh' in ns[0],'smart-uv':'smart_project' in ns[1],'bake':'bake' in ns[0],'export-glb':'gltf' in ns[2]};print('BLENDER_CAP='+json.dumps({'version':bpy.app.version_string,'stages':[k for k,v in stages.items() if v]}))";

const DEFAULT_TIMEOUT_MS = 30_000;
const tails = new Map<string, Promise<void>>();

/** @returns a SHA-256 digest of the exact bytes invoked. */
function digest(value: string | Buffer,): string {
  return createHash("sha256",).update(value,).digest("hex",);
}

async function withInstanceLock<T,>(key: string, fn: () => Promise<T>,): Promise<T> {
  const previous = tails.get(key,) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve,) => {
    release = resolve;
  },);

  tails.set(key, mine,);
  await previous;
  try {
    return await fn();
  } finally {
    if (tails.get(key,) === mine) { tails.delete(key,); }
    release();
  }
}

/** Test seam: drops queued-per-instance tails. */
export function __resetBlenderLocks(): void {
  tails.clear();
}

interface ProcessOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  provenance: BlenderProvenance;
}

/** Drained bytes survive a cancelled read so timeout results keep partial output. */
interface StreamCollector {
  done: Promise<void>;
  text: () => string;
  stop: () => void;
}

function collectStream(stream: ReadableStream<Uint8Array> | null,): StreamCollector {
  if (!stream) {
    // No pipe to drain; stop is a deliberate no-op.
    const noop = () => {/* nothing to cancel */};
    return { done: Promise.resolve(), text: () => "", stop: noop, };
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let stopped = false;
  const done = (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || stopped) { break; }
        text += decoder.decode(chunk.value, { stream: true, },);
      }

      if (!stopped) { text += decoder.decode(); }
    } catch {
      // A killed child can close a pipe mid-read; keep bytes already read.
    } finally {
      try {
        reader.releaseLock();
      } catch { /* reader already cancelled */ }
    }
  })();

  return {
    done,
    text: () => text,
    stop: () => {
      stopped = true;
      try {
        void reader.cancel().catch(() => undefined);
      } catch { /* already drained */ }
    },
  };
}

async function runProcess(argv: string[], timeoutMs: number, scriptDigest: string,): Promise<ProcessOutcome> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const binary = argv[0] ?? "blender";
  const stamp = (exitCode: number | null, timedOut: boolean,): BlenderProvenance => ({
    binary,
    version: "unknown",
    scriptDigest,
    startedAt,
    durationMs: Date.now() - started,
    exitCode,
    timedOut,
  });

  const detached = process.platform !== "win32";
  let proc;
  try {
    proc = spawn({ cmd: argv, stdout: "pipe", stderr: "pipe", detached, },);
  } catch {
    return { stdout: "", stderr: "", exitCode: null, timedOut: false, provenance: stamp(null, false,), };
  }

  // A SIGTERM-trapping child (CUDA init, a recipe catching it) would otherwise
  // wedge the per-instance FIFO lock forever: escalate to a process-group SIGKILL.
  const killTree = () => {
    if (detached && proc.pid !== undefined) {
      try {
        process.kill(-proc.pid, "SIGKILL",);
        return;
      } catch { /* fall back to the direct child */ }
    }

    try {
      proc.kill();
    } catch { /* already gone */ }
  };

  const stdout = collectStream(proc.stdout,);
  const stderr = collectStream(proc.stderr,);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = Promise.withResolvers<boolean>();
  timer = setTimeout(() => {
    killTree();
    timedOut.resolve(true,);
  }, timeoutMs,);

  try {
    const expired = await Promise.race([
      proc.exited.then(() => false, () => false,),
      timedOut.promise,
    ],);

    if (expired) {
      // ponytail: fixed 100ms post-kill stream grace; add a configurable drain if late bytes matter.
      const grace = Promise.withResolvers<void>();
      timer = setTimeout(grace.resolve, STREAM_GRACE_MS,);
      await Promise.race([Promise.allSettled([stdout.done, stderr.done,],), grace.promise,],);
      stdout.stop();
      stderr.stop();
      return {
        stdout: stdout.text(),
        stderr: stderr.text(),
        exitCode: null,
        timedOut: true,
        provenance: stamp(null, true,),
      };
    }

    await Promise.allSettled([stdout.done, stderr.done,],);
    return {
      stdout: stdout.text(),
      stderr: stderr.text(),
      exitCode: proc.exitCode,
      timedOut: false,
      provenance: stamp(proc.exitCode, false,),
    };
  } finally {
    clearTimeout(timer,);
  }
}

/** Parse the probe's single JSON line without trusting any other output. */
export function parseBlenderCapabilities(stdout: string,): BlenderCapabilityInfo | null {
  const line = stdout.split("\n",).find((candidate,) => candidate.startsWith("BLENDER_CAP=",));
  if (!line) { return null; }
  const parsed = safeJsonParse<unknown>(line.slice("BLENDER_CAP=".length,),);
  if (!parsed.ok) { return null; }

  const raw = parsed.value;
  if (!raw || typeof raw !== "object") { return null; }
  const doc = raw as Record<string, unknown>;
  // Official LTS builds report e.g. "4.5.15 LTS"; the pin is the numeric part.
  const rawVersion = typeof doc.version === "string" ? doc.version.trim() : "";
  const version = rawVersion.replace(/\s+LTS$/i, "",);
  const stages = Array.isArray(doc.stages,)
    ? doc.stages.filter((s,): s is BlenderStage =>
      typeof s === "string" && (BLENDER_STAGES as readonly string[]).includes(s,)
    )
    : [];

  if (!version) { return null; }
  return { version, stages, supported: version === REQUIRED_BLENDER_VERSION, };
}

/**
 * Probe one local Blender binary. Never throws; every failure is a value.
 * Result documents are fail-soft like `probeHarnessCommand`.
 */
export async function probeBlender(options: BlenderProbeOptions = {},): Promise<BlenderProbe> {
  const binary = options.binary ?? "blender";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const out = await runProcess(
    [binary, "--background", "--factory-startup", "-noaudio", "--python-exit-code", "1", "--python-expr", PROBE_EXPR,],
    timeoutMs,
    digest(PROBE_EXPR,),
  );

  const info = parseBlenderCapabilities(out.stdout,);
  const provenance = { ...out.provenance, ...(info ? { version: info.version, } : {}), };
  if (out.timedOut) {
    return { ok: false, status: "timeout", message: "Blender capability probe timed out", provenance, };
  }

  if (out.exitCode !== 0) {
    return {
      ok: false,
      status: "unavailable",
      message: `Blender probe exited with ${out.exitCode ?? "unknown"}`,
      provenance,
    };
  }

  if (!info) {
    return { ok: false, status: "malformed", message: "Blender probe emitted no capabilities document", provenance, };
  }

  if (!info.supported) {
    return {
      ok: false,
      status: "unsupported",
      message: `Requires Blender ${REQUIRED_BLENDER_VERSION}, found ${info.version}`,
      info,
      provenance,
    };
  }

  return { ok: true, info, provenance, };
}

function validateJob(spec: BlenderJobSpec,): string | null {
  if (!spec.scriptPath.endsWith(".py",)) { return "recipe must be a .py file"; }
  if (!(BLENDER_STAGES as readonly string[]).includes(spec.stage,)) { return "unknown stage"; }
  return null;
}

/**
 * Run one recipe under a fixed argv shape. Jobs for the same instance are
 * FIFO-serialized; no user-controlled flag can reach Blender. Never throws.
 */
export async function runBlenderJob(spec: BlenderJobSpec,): Promise<BlenderJobResult> {
  const invalid = validateJob(spec,);
  if (invalid) { return { ok: false, status: "invalid", message: invalid, }; }
  const key = spec.instanceId ?? "default";
  return withInstanceLock(key, async () => {
    const binary = spec.binary ?? "blender";
    const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const serialized = safeJsonStringify({ stage: spec.stage, params: spec.params ?? {}, },);
    if (!serialized.ok) { return { ok: false, status: "invalid", message: serialized.error.message, }; }

    let recipe: Buffer;
    try {
      recipe = fs.readFileSync(spec.scriptPath,);
    } catch (error) {
      return {
        ok: false,
        status: "invalid",
        message: `Cannot read recipe: ${error instanceof Error ? error.message : String(error,)}`,
      };
    }

    const out = await runProcess(
      [
        binary,
        "--background",
        "--factory-startup",
        "-noaudio",
        "--python-exit-code",
        "1",
        "--python",
        spec.scriptPath,
        "--",
        serialized.value,
      ],
      timeoutMs,
      digest(recipe,),
    );

    if (out.timedOut) {
      return { ok: false, status: "timeout", message: "Blender job timed out", provenance: out.provenance, };
    }

    if (out.exitCode !== 0) {
      return {
        ok: false,
        status: "failed",
        message: `Blender job exited with ${out.exitCode ?? "unknown"}: ${out.stderr.trim().slice(-500,)}`,
        provenance: out.provenance,
      };
    }

    return { ok: true, stdout: out.stdout, provenance: out.provenance, };
  },);
}
