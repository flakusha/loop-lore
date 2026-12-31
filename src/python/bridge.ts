// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400

/**
 * Local python3 bridge: fail-soft capability probe and serialized one-shot
 * jobs. Shape mirrors `src/blender/bridge.ts` (probe marker line, fixed
 * argv, FIFO per-instance lock, sha256 provenance, fail-soft unions,
 * shell-stub tests) without Blender's binary, stages, or version pin: the
 * probe reports the interpreter version and `supported` stays true whenever
 * the interpreter runs (report-only; a version floor arrives with the first
 * consumer that needs one). Package presence also waits for a consumer —
 * the probe prints `{version}` only. Windows PATH discovery falls back
 * from `python3` to `python` via the shared candidates.
 */

import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { join, relative, resolve, sep, } from "node:path";
import { BINARY_CANDIDATES, findBinary, } from "../services/external-server-utils";
import { appTmpRoot, } from "../test-utils/tmp-root";
import { safeJsonParse, safeJsonStringify, } from "../utils";
import { type BridgeProvenance, bridgeScriptDigest, runBridgeProcess, } from "../utils/bridge-process";
import { createInstanceLock, } from "../utils/instance-lock";

/** What a probe learned from one python3 binary. */
export interface PythonCapabilityInfo {
  version: string;
  /** Report-only until a consumer needs a floor; true when the version parsed. */
  supported: boolean;
}

/** Reproducible stamp attached to every outcome that reached a process. */
export type PythonProvenance = BridgeProvenance;

export interface PythonProbeOptions {
  /** Path or PATH name; injectable so tests never launch python. */
  binary?: string;
  /** Operator-provisioned venv; its interpreter (`bin/python` or `Scripts/python.exe`) replaces `binary` when given. */
  venvPath?: string;
  timeoutMs?: number;
}

export type PythonProbeStatus = "unavailable" | "timeout" | "unsupported" | "malformed";

export type PythonProbe =
  | { ok: true; info: PythonCapabilityInfo; provenance: PythonProvenance }
  | {
    ok: false;
    status: PythonProbeStatus;
    message: string;
    info?: PythonCapabilityInfo;
    provenance?: PythonProvenance;
  };

/** Operator-provisioned recipe; `scriptPath` must never come from HTTP input. */
export interface PythonJobSpec {
  scriptPath: string;
  params?: Record<string, unknown>;
  /** Working dir for the child; when given, `root` is required, the dir must stay under it, a relative workdir resolves against `root` (the path validated), and `scriptPath`/`binary` should be absolute (the child resolves relatives against the workdir). */
  workdir?: string;
  /** Operator-configured root the workdir is confined to. */
  root?: string;
  /** Operator-provisioned venv; its interpreter (`bin/python` or `Scripts/python.exe`) replaces `binary` when given. Dependencies are installed out of band by the operator — the bridge never runs `pip install` (no network, no arbitrary code in the request path). */
  venvPath?: string;
  binary?: string;
  timeoutMs?: number;
  instanceId?: string;
}

export type PythonJobResult =
  | { ok: true; stdout: string; provenance: PythonProvenance }
  | {
    ok: false;
    status: "invalid" | "unavailable" | "timeout" | "failed";
    message: string;
    provenance?: PythonProvenance;
  };

const PROBE_EXPR = "import sys,json;print('PY_CAP='+json.dumps({'version':sys.version.split()[0]}))";

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Retained stdout/stderr per run. Probe output is a few hundred bytes and a
 * recipe's structured result belongs in files, not a pipe: past the cap the
 * collector keeps draining (discarding) so a verbose child never blocks, and
 * the retained head gains a truncation marker.
 */
export const PYTHON_MAX_STREAM_CHARS = 64 * 1024;
/** Per-instance FIFO lock for python jobs (own scope; blender bridge has its own). */
const instanceLock = createInstanceLock();

/**
 * The interpreter for a probe or job: a named venv's `bin/python` wins over
 * `Scripts/python.exe` (Windows layout), which wins over an explicit binary.
 * Null when the named venv has no interpreter in either layout.
 */
function venvBinary(venvPath: string | undefined, binary: string | undefined,): string | null {
  if (!venvPath) { return binary ?? findBinary("python",) ?? BINARY_CANDIDATES.python[0]; }
  const posix = join(venvPath, "bin", "python",);
  if (fs.existsSync(posix,)) { return posix; }
  const windows = join(venvPath, "Scripts", "python.exe",);
  return fs.existsSync(windows,) ? windows : null;
}

/** Test seam: drops queued-per-instance tails. */
export function __resetPythonLocks(): void {
  instanceLock.reset();
}

/** Parse the probe's single JSON line without trusting any other output. */
export function parsePythonCapabilities(stdout: string,): PythonCapabilityInfo | null {
  const line = stdout.split("\n",).find((candidate,) => candidate.startsWith("PY_CAP=",));
  if (!line) { return null; }
  const parsed = safeJsonParse<unknown>(line.slice("PY_CAP=".length,),);
  if (!parsed.ok) { return null; }

  const raw = parsed.value;
  if (!raw || typeof raw !== "object") { return null; }
  const doc = raw as Record<string, unknown>;
  const version = typeof doc.version === "string" ? doc.version.trim() : "";
  if (!version) { return null; }
  return { version, supported: true, };
}

/**
 * Probe one local python3 binary. Never throws; every failure is a value.
 */
export async function probePython(options: PythonProbeOptions = {},): Promise<PythonProbe> {
  const binary = venvBinary(options.venvPath, options.binary,);
  if (!binary) {
    return {
      ok: false,
      status: "unavailable",
      message: `venv python not found at ${join(options.venvPath ?? "", "bin", "python",)} or ${
        join(options.venvPath ?? "", "Scripts", "python.exe",)
      }`,
    };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const out = await runBridgeProcess([binary, "-c", PROBE_EXPR,], {
    timeoutMs,
    scriptDigest: bridgeScriptDigest(PROBE_EXPR,),
    maxStreamChars: PYTHON_MAX_STREAM_CHARS,
    fallbackBinary: "python3",
  },);

  const info = parsePythonCapabilities(out.stdout,);
  const provenance = { ...out.provenance, ...(info ? { version: info.version, } : {}), };
  if (out.spawnError) {
    return {
      ok: false,
      status: "unavailable",
      message: `Cannot start Python probe: ${out.spawnError}`,
      provenance,
    };
  }

  if (out.timedOut) {
    return { ok: false, status: "timeout", message: "Python capability probe timed out", provenance, };
  }

  if (out.exitCode !== 0) {
    return {
      ok: false,
      status: "unavailable",
      message: `Python probe exited with ${out.exitCode ?? "unknown"}`,
      provenance,
    };
  }

  if (!info) {
    return { ok: false, status: "malformed", message: "Python probe emitted no capabilities document", provenance, };
  }

  return { ok: true, info, provenance, };
}

function withinRoot(root: string, candidate: string,): boolean {
  const scoped = relative(root, candidate,);
  return scoped === "" || (scoped !== ".." && !scoped.startsWith(`..${sep}`,));
}

function validateJob(spec: PythonJobSpec,): string | null {
  if (!spec.scriptPath.endsWith(".py",)) { return "recipe must be a .py file"; }
  if (spec.venvPath && !venvBinary(spec.venvPath, undefined,)) {
    return `venv python not found at ${join(spec.venvPath, "bin", "python",)} or ${
      join(spec.venvPath, "Scripts", "python.exe",)
    }`;
  }

  if (spec.workdir !== undefined && spec.root === undefined) {
    return "workdir requires an operator-configured root";
  }

  if (spec.root === undefined) { return null; }

  const root = resolve(spec.root,);
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root,);
  } catch (err) {
    return `Cannot resolve configured root: ${err instanceof Error ? err.message : String(err,)}`;
  }

  if (spec.workdir !== undefined) {
    const workdir = resolve(root, spec.workdir,);
    if (!withinRoot(root, workdir,)) { return "workdir is outside the configured root"; }
    try {
      if (!withinRoot(realRoot, fs.realpathSync(workdir,),)) {
        return "workdir is outside the configured root";
      }
    } catch (err) {
      return `Cannot resolve workdir: ${err instanceof Error ? err.message : String(err,)}`;
    }
  }

  try {
    if (!withinRoot(realRoot, fs.realpathSync(resolve(spec.scriptPath,),),)) {
      return "recipe is outside the configured root";
    }
  } catch {
    // Unreadable recipes are reported by the read step in runPythonJob.
  }

  return null;
}

/**
 * Run one recipe under a fixed argv shape. Jobs for the same instance are
 * FIFO-serialized; no user-controlled flag can reach python. Never throws.
 */
export async function runPythonJob(spec: PythonJobSpec,): Promise<PythonJobResult> {
  const invalid = validateJob(spec,);
  if (invalid) { return { ok: false, status: "invalid", message: invalid, }; }
  const key = spec.instanceId ?? "default";
  return instanceLock.withLock(key, async () => {
    const binary = venvBinary(spec.venvPath, spec.binary,) ?? "python3";
    const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const serialized = safeJsonStringify(spec.params ?? {},);
    if (!serialized.ok) { return { ok: false, status: "invalid", message: serialized.error.message, }; }

    let recipe: Buffer;
    try {
      recipe = fs.readFileSync(spec.scriptPath,);
    } catch (err) {
      return {
        ok: false,
        status: "invalid",
        message: `Cannot read recipe: ${err instanceof Error ? err.message : String(err,)}`,
      };
    }

    let tempDir: string | undefined;
    try {
      tempDir = await fsPromises.mkdtemp(join(appTmpRoot("python",), "loop-lore-python-",),);
      const executedPath = join(tempDir, "recipe.py",);
      await fsPromises.writeFile(executedPath, recipe,);
      const cwd = spec.root && spec.workdir !== undefined ? resolve(spec.root, spec.workdir,) : spec.workdir;
      const out = await runBridgeProcess(
        [binary, executedPath, "--", serialized.value,],
        {
          timeoutMs,
          scriptDigest: bridgeScriptDigest(recipe,),
          maxStreamChars: PYTHON_MAX_STREAM_CHARS,
          fallbackBinary: "python3",
          cwd,
        },
      );

      if (out.spawnError) {
        return {
          ok: false,
          status: "unavailable",
          message: `Cannot start python: ${out.spawnError}`,
          provenance: out.provenance,
        };
      }

      if (out.timedOut) {
        return { ok: false, status: "timeout", message: "Python job timed out", provenance: out.provenance, };
      }

      if (out.exitCode !== 0) {
        return {
          ok: false,
          status: "failed",
          message: `Python job exited with ${out.exitCode ?? "unknown"}: ${out.stderr.trim().slice(-500,)}`,
          provenance: out.provenance,
        };
      }

      return { ok: true, stdout: out.stdout, provenance: out.provenance, };
    } catch (err) {
      return {
        ok: false,
        status: "unavailable",
        message: `Cannot stage recipe: ${err instanceof Error ? err.message : String(err,)}`,
      };
    } finally {
      if (tempDir) { await fsPromises.rm(tempDir, { recursive: true, force: true, },).catch(() => undefined); }
    }
  },);
}
