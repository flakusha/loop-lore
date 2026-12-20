// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared utilities for external server management (llama.cpp, sd.cpp).
 *
 * Used by both the production ServerExternalManager and the e2e test helper.
 */

import { Glob, } from "bun";
import fs from "node:fs";
import { homedir as osHomedir, } from "node:os";
import { resolve, } from "node:path";
import { platform, } from "node:process";
import { safeFetch, } from "../utils";

// ── Binary discovery ──────────────────────────────────────

const WINDOWS_EXE_SUFFIX = ".exe";

/**
 * Absolute candidates outside PATH, searched after the PATH name. Order is
 * documented in `findBinary`: tilde paths expand via os.homedir() (never a
 * shell), globs are resolved and sorted deterministically.
 */
const BLENDER_ABSOLUTE_CANDIDATES = [
  "~/.local/bin/blender",
  "/opt/blender-bin-*/blender",
  "/opt/blender*/blender",
] as const;

export const BINARY_CANDIDATES = {
  "llama-cpp": ["llama-server", "llama-server-vk",],
  "llama-swap": ["llama-swap",],
  "sd-cpp": ["sd-server",],
  honkbox: ["honkbox",],
  blender: ["blender",],
  /** PATH names only — venv interpreters arrive via explicit `spec.venvPath`, never glob discovery. */
  python: ["python3", "python",],
  /** RAG PDF extraction system tools (F5b); PATH names only. */
  pdftotext: ["pdftotext",],
  pdftoppm: ["pdftoppm",],
  tesseract: ["tesseract",],
} as const;

/** Static build/install guidance; no runtime values, discovery, or secrets. */
const BINARY_RESOLUTION_HINTS: Record<keyof typeof BINARY_CANDIDATES, string> = {
  "llama-cpp":
    "Run bun run init --with-vendor (or bun run vendor:sync) to install llama.cpp under vendor/ (prebuilt llama-server only when the manifest pins a release for this host, otherwise the pinned source), then put the stored llama-server (llama-server.exe on Windows) on PATH or set config binaryPath (which wins over PATH); optionally run bun run vendor:build for a from-source build in the OS temp dir; see docs/guide/installation.md#build-scenarios.",
  "llama-swap":
    "Run bun run init --with-vendor (or bun run vendor:sync) to install the prebuilt llama-swap binary under vendor/ and record its binaryPath in config.local.yaml; a configured binaryPath wins over PATH, otherwise put llama-swap on PATH; it is a proxy and does not need the CMake vendor:build path; see docs/guide/installation.md#build-scenarios.",
  "sd-cpp":
    "Build stable-diffusion.cpp with CMake and a C++ toolchain, then put sd-server (sd-server.exe on Windows) on PATH or set config binaryPath (which wins over PATH); see docs/guide/installation.md#build-scenarios.",
  honkbox:
    "Build honkbox with the Rust toolchain, then put honkbox on PATH or set config binaryPath (which wins over PATH); see docs/guide/installation.md#build-scenarios.",
  blender:
    "Install Blender from upstream (no build required), then put blender on PATH or set config binaryPath (which wins over PATH); see docs/guide/installation.md#build-scenarios.",
  python:
    "Install Python 3 from your OS package manager (no build required), then put python3 (or python, as on Windows) on PATH or set config binaryPath (which wins over PATH); see docs/guide/installation.md#build-scenarios.",
  pdftotext:
    "Install poppler-utils from your OS package manager so pdftotext is on PATH; PDF uploads are rejected loudly while it is missing.",
  pdftoppm:
    "Install poppler-utils from your OS package manager so pdftoppm is on PATH; scanned-PDF OCR uploads are rejected loudly while it is missing.",
  tesseract:
    "Install tesseract-ocr from your OS package manager so tesseract is on PATH; scanned-PDF OCR uploads are rejected loudly while it is missing.",
};

/**
 * Build guidance for a missing binary, safe to attach to a log field.
 * @param type
 */
export function binaryResolutionHint(type: keyof typeof BINARY_CANDIDATES,): string {
  return BINARY_RESOLUTION_HINTS[type];
}

/**
 * @param name
 */
function getBinaryNameWithSuffix(name: string,): string[] {
  const names = [name,];
  if (platform === "win32") {
    names.push(`${name}${WINDOWS_EXE_SUFFIX}`,);
  }

  return names;
}

export interface FindBinaryOptions {
  /** Injectable PATH lookup for tests. */
  which?: (name: string,) => string | null;
  /** Injectable homedir for tilde expansion in tests. */
  homedir?: () => string;
  /** Injectable glob matcher (pattern → matched absolute paths). */
  globSync?: (pattern: string,) => string[];
  /** Injectable existence check for literal absolute candidates. */
  exists?: (path: string,) => boolean;
  /** Explicit binary path override (config-provided). Wins over PATH; invalid paths throw. */
  binaryPath?: string | null;
}

/**
 * Resolve a binary for `type`. Candidate order for entries that mix PATH
 * names and absolute paths:
 *
 * 0. An explicit `binaryPath` (config override), when supplied. It must
 *    resolve to an existing file; a bad value throws instead of falling
 *    through to discovery.
 * 1. The PATH name (`which`), so an operator install on PATH wins.
 * 2. Literal tilde paths in listed order (`~` expands via os.homedir(),
 *    never a shell); taken when the expanded file exists.
 * 3. Glob candidates, deterministic per pattern: matches are sorted so
 *    versioned dirs like `/opt/blender-bin-4.9` sort DESCENDING — the
 *    highest version wins; non-versioned `/opt/blender*` globs sort
 *    ASCENDING and take the first (lexicographically smallest) match.
 */
export function findBinary(
  type: keyof typeof BINARY_CANDIDATES,
  options: FindBinaryOptions = {},
): string | null {
  const which = options.which ?? Bun.which;
  const homedir = options.homedir ?? osHomedir;
  const globSync = options.globSync ??
    ((pattern: string,) => Array.from(new Glob(pattern.slice(1,),).scanSync("/",), (p,) => `/${p}`,));

  const exists = options.exists ?? fs.existsSync;

  const override = resolveBinaryOverride(options.binaryPath, exists,);
  if (override) { return override; }

  const pathHit = resolvePathCandidate(type, which,);
  if (pathHit) { return pathHit; }

  if (type === "blender") {
    const blenderHit = resolveBlenderCandidate(BLENDER_ABSOLUTE_CANDIDATES, homedir, globSync, exists,);
    if (blenderHit) { return blenderHit; }
  }

  return null;
}

function resolveBinaryOverride(binaryPath: string | null | undefined, exists: (p: string,) => boolean,): string | null {
  if (binaryPath === undefined || binaryPath === null) { return null; }
  if (binaryPath.trim() === "") {
    throw new Error("Invalid binaryPath: expected an absolute path or a path relative to the repo root",);
  }

  // Config paths follow the other auto-start path knobs: relative paths
  // resolve against the process cwd (the repo root for the running app).
  const resolved = resolve(binaryPath,);
  if (!exists(resolved,)) {
    throw new Error(
      `Configured binaryPath does not exist: ${resolved}. Fix binaryPath or remove it to fall back to PATH discovery.`,
    );
  }

  return resolved;
}

function resolvePathCandidate(
  type: keyof typeof BINARY_CANDIDATES,
  which: (name: string,) => string | null,
): string | null {
  for (const candidate of BINARY_CANDIDATES[type]) {
    for (const actualName of getBinaryNameWithSuffix(candidate,)) {
      const result = which(actualName,);
      if (result) { return result; }
    }
  }

  return null;
}

function resolveBlenderCandidate(
  candidates: readonly string[],
  homedir: () => string,
  globSync: (pattern: string,) => string[],
  exists: (path: string,) => boolean,
): string | null {
  for (const candidate of candidates) {
    for (const actualName of getBinaryNameWithSuffix(candidate,)) {
      const hit = resolveBlenderName(actualName, homedir, globSync, exists,);
      if (hit) { return hit; }
    }
  }

  return null;
}

function resolveBlenderName(
  actualName: string,
  homedir: () => string,
  globSync: (pattern: string,) => string[],
  exists: (path: string,) => boolean,
): string | null {
  if (actualName.startsWith("~",)) {
    const expanded = actualName.replace(/^~\/?/, `${homedir()}/`,);
    if (exists(expanded,)) { return expanded; }
    return null;
  }

  if (!actualName.includes("*",)) {
    if (exists(actualName,)) { return actualName; }
    return null;
  }

  const matches = globSync(actualName,);
  matches.sort(actualName.startsWith("/opt/blender-bin-",) ? compareDescending : undefined,);
  if (matches.length > 0) { return matches[0]!; }
  return null;
}

/**
 * Sorts versioned absolute paths so the highest trailing version sorts
 * first (e.g. `/opt/blender-bin-4.9/blender` before `-4.5`). Version-less
 * names sort after versioned ones, lexicographically descending.
 */
function compareDescending(a: string, b: string,): number {
  const va = extractVersion(a,), vb = extractVersion(b,);
  if (va !== null && vb !== null) {
    if (va !== vb) { return compareVersionParts(vb, va,); }
    return b.localeCompare(a,);
  }

  if (va !== null) { return -1; }
  if (vb !== null) { return 1; }
  return b.localeCompare(a,);
}

function extractVersion(path: string,): string | null {
  const match = /(\d+(?:\.\d+)*)\/[^/]*$/.exec(path,);
  return match?.[1] ?? null;
}

function compareVersionParts(a: string, b: string,): number {
  const pa = a.split(".",).map(Number,), pb = b.split(".",).map(Number,);
  for (let i = 0; i < Math.max(pa.length, pb.length,); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) { return d; }
  }

  return 0;
}

// ── Port verification ─────────────────────────────────────

/**
 * Best-effort snapshot: does `port` look free *right now*?
 *
 * Bind-then-release is inherently racy (TOCTOU) — another process may grab
 * the port between this check and the later spawn. Callers use it as a fast
 * pre-spawn skip; a busy port can still surface later as a failed readiness
 * wait at spawn.
 * @param port
 * @returns {boolean}
 */
export function isPortFree(port: number,): boolean {
  try {
    const server = Bun.serve({ port, fetch: () => new Response("ok",), },);
    void (async () => {
      try {
        await server.stop();
      } catch {
        /* probe port check — ignore */
      }
    })();

    return true;
  } catch {
    return false;
  }
}

// ── Health check option types ─────────────────────────────

/** */
export interface WaitForHealthOptions {
  timeoutMs: number;
  intervalMs?: number;
}

/** */
export interface WaitForPortOptions {
  timeoutMs: number;
}

// ── Health checks ─────────────────────────────────────────

/**
 * @param url
 * @param opts
 * @returns {Promise<boolean>}
 */
export async function waitForHealth(url: string, opts: WaitForHealthOptions,): Promise<boolean> {
  const intervalMs = opts.intervalMs ?? 500;
  const deadline = Date.now() + opts.timeoutMs;
  while (Date.now() < deadline) {
    // Readiness = any 2xx response; body may be empty/text, not JSON.
    const result = await safeFetch<string>(url, { timeout: 2_000, parseJson: false, },);
    if (result.ok) { return true; }
    await new Promise((r,) => setTimeout(r, intervalMs,));
  }

  return false;
}

/**
 * @param port
 * @param opts
 * @returns {Promise<boolean>}
 */
export async function waitForPort(port: number, opts: WaitForPortOptions,): Promise<boolean> {
  const deadline = Date.now() + opts.timeoutMs;
  while (Date.now() < deadline) {
    const result = await safeFetch(`http://127.0.0.1:${port}/`, { timeout: 2_000, },);
    // Any HTTP response (any status) means the port is serving.
    if (result.ok || result.status !== undefined) { return true; }
    await new Promise((r,) => setTimeout(r, 500,));
  }

  return false;
}

/**
 * @param path
 * @returns {boolean}
 */
export function isHuggingFaceRef(path: string,): boolean {
  return /^[\w-]+\/[\w.-]+:\w+$/i.test(path,);
}
