// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Native module loader — Bun FFI bridge for pre-compiled hot binaries.
 *
 * Loads `libloop_lore_native.{so,dylib,dll}` (built from
 * `native/loop-lore-native/`, a Rust cdylib crate) via `bun:ffi` dlopen.
 * Every accessor is failure-tolerant: when the binary is missing, the
 * platform is unsupported, or dlopen/version checks fail, the loader
 * reports the module as unavailable so callers fall back to the pure-TS
 * implementation. This is the *integration sample* for pre-compiled code:
 * no application code outside `src/native/` ever touches FFI directly.
 * @module native-loader
 */

import { dlopen, FFIType, } from "bun:ffi";
import { existsSync, } from "node:fs";
import { join, resolve, } from "node:path";

// TODO(env): bun-only — bun:ffi dlopen and import.meta.dir are the single FFI resolution point; add a node adapter here when a node target lands.

/**
ABI version the loader requires (packed `(major<<16)|(minor<<8)|patch`).
 */
const REQUIRED_ABI_VERSION = (0 << 16) | (5 << 8);

/**
Platform → shared-library filename, matching the Rust crate output name.
 */
const BINARY_NAMES: Record<NodeJS.Platform, string | undefined> = {
  linux: "libloop_lore_native.so",
  darwin: "libloop_lore_native.dylib",
  win32: "loop_lore_native.dll",
  // Unsupported platforms deliberately resolve to undefined → fallback.
  aix: undefined,
  android: undefined,
  freebsd: undefined,
  haiku: undefined,
  openbsd: undefined,
  sunos: undefined,
  netbsd: undefined,
  cygwin: undefined,
};

/**
FFI symbol definitions — must match the Rust ABI contract in lib.rs.
Core symbols are always required; the optional cosine export lives in a
separate table so a default-off `cosine` build can retry the core table and
still load the rest.
 */
const CORE_SYMBOLS = {
  ll_version: { args: [] as never[], returns: FFIType.i32, },
  ll_blake3: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64,],
    returns: FFIType.i32,
  },
  ll_zstd_compress: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.i32,],
    returns: FFIType.i32,
  },
  ll_zstd_decompress: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64,],
    returns: FFIType.i32,
  },
  ll_zstd_decompress_bound: {
    args: [FFIType.ptr, FFIType.u64,],
    returns: FFIType.i64,
  },
  ll_gguf_probe: {
    args: [FFIType.ptr, FFIType.u64, FFIType.ptr, FFIType.u64,],
    returns: FFIType.i32,
  },
} as const;

/** Optional feature-gated symbol table (absent in default-off builds). */
const COSINE_SYMBOL = {
  ll_cosine_topk: {
    args: [
      FFIType.ptr,
      FFIType.u64,
      FFIType.ptr,
      FFIType.u64,
      FFIType.u64,
      FFIType.f32,
      FFIType.ptr,
      FFIType.ptr,
      FFIType.u64,
    ],
    returns: FFIType.i32,
  },
} as const;

const SYMBOLS = { ...CORE_SYMBOLS, ...COSINE_SYMBOL, } as const;

/** */
export interface NativeBlake3Symbols {
  /**
  Packed ABI version.
   */
  ll_version(): number;
  /**
  Blake3 into a caller buffer. 0 = success, -1 = bad args.
   */
  ll_blake3(data: Uint8Array, len: number, out: Uint8Array, outLen: number,): number;
}

export interface NativeZstdSymbols {
  ll_zstd_compress(data: Uint8Array, len: number, out: Uint8Array, outLen: number, level: number,): number;
  ll_zstd_decompress(data: Uint8Array, len: number, out: Uint8Array, outLen: number,): number;
  ll_zstd_decompress_bound(data: Uint8Array, len: number,): number | bigint;
}

/** GGUF header probe — mirrors `ll_gguf_probe` in the Rust crate. */
export interface NativeGgufSymbols {
  /**
  Probe a GGUF blob header into a 32-byte summary. 0 = ok, -1 = bad args,
  -2 = bad magic, -3 = truncated, -4 = corrupt.
   */
  ll_gguf_probe(data: Uint8Array, len: number, out: Uint8Array, outLen: number,): number;
}

/** Batch cosine top-k — mirrors `ll_cosine_topk` in the Rust crate. */
export interface NativeCosineSymbols {
  /**
  Top-k cosine scores over a flat row-major f32 matrix. Returns the number
  of hits written, or -1 on bad args. Ties prefer the earlier row index.
   */
  ll_cosine_topk(
    query: Float32Array,
    queryLen: number,
    matrix: Float32Array,
    rows: number,
    dims: number,
    minScore: number,
    outIdx: Int32Array,
    outScores: Float32Array,
    outCap: number,
  ): number;
}

/**
Resolved native module state (lazy, cached after first load attempt).
 */
type NativeBaseSymbols = NativeBlake3Symbols & NativeZstdSymbols & NativeGgufSymbols;
let cachedModule:
  | { handle: NativeBaseSymbols & Partial<NativeCosineSymbols>; version: number }
  | null
  | undefined;

/**
 * Reset the cached load state — test seam so unit tests can exercise each
 * load path (success, ABI drift, dlopen failure) in sequence.
 * @internal Test-only; never call from application code.
 * @returns {void}
 */
export function __resetNativeModuleCache(): void {
  cachedModule = undefined;
}

/**
 * Locate the shared library for the current platform/arch.
 *
 * Honors `$CARGO_TARGET_DIR` first (cargo honors the same variable for
 * build artifacts); otherwise resolves against the cargo workspace `target/`
 * at the repo root, anchored at this module so it works from any cwd.
 * @param cargoTargetDir - `$CARGO_TARGET_DIR` passed by the caller; omitted
 * means the fixed repo-root `target/` path.
 * @returns Absolute path to the binary, or null when this platform is unsupported.
 */
export function resolveNativeBinaryPath(cargoTargetDir?: string,): string | null {
  const fileName = BINARY_NAMES[process.platform];
  if (fileName === undefined) {
    return null;
  }

  // ponytail: assumes the fixed monorepo depth when no override is set;
  // loader.test.ts pins the Cargo.toml marker so a future move fails the test
  // instead of silently probing a package-local target/.
  const repoRoot = join(import.meta.dir, "..", "..", "..", "..",);
  const targetRoot = cargoTargetDir?.trim()
    ? resolve(cargoTargetDir.trim(),)
    : join(repoRoot, "target",);

  const debugCandidate = join(targetRoot, "debug", fileName,);
  const releaseCandidate = join(targetRoot, "release", fileName,);
  return existsSync(releaseCandidate,) ? releaseCandidate : debugCandidate;
}

/**
 * Attempt to load the native module. Result is cached; subsequent calls are
 * cheap. Never throws — failures degrade to `null` (fallback path).
 * @returns The dlopen handle + verified ABI version, or null when
 *   unavailable (missing binary, wrong platform, version mismatch, dlopen error).
 */
export function getNativeModule(): {
  handle: NativeBaseSymbols & Partial<NativeCosineSymbols>;
  version: number;
} | null {
  if (cachedModule !== undefined) {
    return cachedModule;
  }

  const binaryPath = resolveNativeBinaryPath(process.env.CARGO_TARGET_DIR,);
  if (binaryPath === null || !existsSync(binaryPath,)) {
    cachedModule = null;
    return cachedModule;
  }

  try {
    let symbols: Record<string, unknown>;
    try {
      symbols = dlopen(binaryPath, SYMBOLS as any,).symbols as unknown as Record<string, unknown>;
    } catch {
      // Optional cosine symbol missing (default-off feature build): retry the
      // core table so blake3/zstd/gguf keep working and cosine falls back to TS.
      symbols = dlopen(binaryPath, CORE_SYMBOLS as any,).symbols as unknown as Record<string, unknown>;
    }

    const handle = symbols as unknown as NativeBaseSymbols & Partial<NativeCosineSymbols>;
    const version = handle.ll_version();
    if (version !== REQUIRED_ABI_VERSION) {
      // ABI drift — refuse the binary rather than misbehave silently.
      cachedModule = null;
      return cachedModule;
    }

    cachedModule = { handle, version, };
  } catch {
    cachedModule = null;
  }

  return cachedModule;
}

/**
 * True when the native binary is loaded and ABI-verified.
 * @returns Whether native BLAKE3 is available.
 */
export function isNativeAvailable(): boolean {
  return getNativeModule() !== null;
}

/**
 * Current native module status for diagnostics (health probe / telemetry).
 * @returns A stable, serializable status object.
 */
export function getNativeStatus(): {
  available: boolean;
  implementation: "rust" | "none";
  version?: number;
  binaryPath?: string;
  platform: NodeJS.Platform;
} {
  const module = getNativeModule();
  return {
    available: module !== null,
    implementation: module === null ? "none" : "rust",
    version: module?.version,
    binaryPath: resolveNativeBinaryPath(process.env.CARGO_TARGET_DIR,) ?? undefined,
    platform: process.platform,
  };
}
