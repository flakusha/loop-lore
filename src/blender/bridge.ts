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

import fs from "node:fs";
import { safeJsonParse, safeJsonStringify, } from "../utils";
import { type BridgeProvenance, bridgeScriptDigest, runBridgeProcess, } from "../utils/bridge-process";
import { createInstanceLock, } from "../utils/instance-lock";

/**
 * Retained stdout/stderr per run. Probe output is a few hundred bytes, but
 * Blender's own progress logging is verbose: past the cap the collector keeps
 * draining (discarding) so the child never blocks on a full pipe, and the
 * retained head gains a truncation marker.
 */
export const BLENDER_MAX_STREAM_CHARS = 256 * 1024;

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
export type BlenderProvenance = BridgeProvenance;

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
  /** Aborts the running process (process-group kill). */
  signal?: AbortSignal;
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

/** Per-instance FIFO lock for blender jobs (own scope; python bridge has its own). */
const instanceLock = createInstanceLock();

/** Test seam: drops queued-per-instance tails. */
export function __resetBlenderLocks(): void {
  instanceLock.reset();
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
  const out = await runBridgeProcess(
    [binary, "--background", "--factory-startup", "-noaudio", "--python-exit-code", "1", "--python-expr", PROBE_EXPR,],
    {
      timeoutMs,
      scriptDigest: bridgeScriptDigest(PROBE_EXPR,),
      maxStreamChars: BLENDER_MAX_STREAM_CHARS,
      fallbackBinary: "blender",
    },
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
  return instanceLock.withLock(key, async () => {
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

    const out = await runBridgeProcess(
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
      {
        timeoutMs,
        scriptDigest: bridgeScriptDigest(recipe,),
        maxStreamChars: BLENDER_MAX_STREAM_CHARS,
        fallbackBinary: "blender",
        signal: spec.signal,
      },
    );

    if (out.cancelled) {
      return { ok: false, status: "failed", message: "Blender job cancelled", provenance: out.provenance, };
    }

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
