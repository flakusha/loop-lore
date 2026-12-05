// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * openat2(RESOLVE_BENEATH) hardened open for the harness fs bridges.
 *
 * The bridges pre-resolve the agent path and re-verify the opened descriptor
 * (`assertHandleWithinScope` in `runtime.ts`), but the open call itself used
 * to resolve symlinks with no confinement: a swap landing outside the root at
 * exactly the open call relied entirely on the post-open recheck. This module
 * closes the open call itself — `openat2` with `RESOLVE_BENEATH` makes the
 * kernel refuse an escaping resolution, so the losing draw never opens.
 *
 * Mechanism: `bun:ffi` `dlopen("libc.so.6")`, no new dependency and no build
 * step. The table loads lazily on first bridge use and the handle is kept for
 * process life. Every failure degrades to the legacy path: non-Linux, missing
 * libc symbol, seccomp-denied syscall, and any unexpected `-1` all return
 * null/false so the caller falls back to the resolve + recheck path, which
 * fails closed on its own. Nothing here throws for refusal-shaped outcomes.
 *
 * Flag choice: RESOLVE_BENEATH refuses escapes (`..`, absolute paths, outside
 * symlinks) while serving relative inside links. It also refuses ABSOLUTE
 * symlinks even when they point inside the root (verified by probe), so those
 * legit cases fall back to the legacy path, which serves them after its own
 * recheck. RESOLVE_NO_MAGICLINKS additionally blocks /proc-style magic-link
 * tricks through the sandbox. New-file creation uses O_CREAT|O_EXCL, matching
 * the legacy `wx` create-only semantics.
 */

import { dlopen, } from "bun:ffi";
import fsPromises from "node:fs/promises";
import { isAbsolute, relative, sep, } from "node:path";

const O_RDWR = 0o2;
const O_CREAT = 0o100;
const O_EXCL = 0o200;
const O_DIRECTORY = 0o200000;
const O_NOFOLLOW = 0o400000;
const O_PATH = 0o10000000;
const O_CLOEXEC = 0o2000000;
const RESOLVE_BENEATH = 0x08;
const RESOLVE_NO_MAGICLINKS = 0x02;
/** `struct open_how` at version 0: three little-endian u64s. */
const OPEN_HOW_BYTES = 24;
/** Leaf-write mode for create-only opens, mirroring the legacy `wx`. */
const CREATE_MODE = 0o666;

/** The libc surface this module needs, bound lazily via `bun:ffi`. */
interface BeneathNative {
  open: (path: string, flags: number,) => number;
  openat2: (dirfd: number, path: string, how: Uint8Array, size: number,) => number;
  read: (fd: number, buf: Uint8Array, count: number,) => bigint;
  write: (fd: number, buf: Uint8Array, count: number,) => bigint;
  ftruncate: (fd: number, length: number,) => number;
  close: (fd: number,) => number;
}

/** Process-kept libc handle: loaded once, never closed. */
let cached: BeneathNative | null | undefined;
/** Test seam: false forces the legacy fallback, null restores probing. */
let forced: boolean | null = null;

/**
 * Force or release the hardened path. Test-only seam.
 * @param value - false forces legacy fallback; null restores normal probing.
 */
export function setBeneathAvailableForTests(value: boolean | null,): void {
  forced = value;
}

/** Load the libc table once; null on any platform/symbol failure. */
function loadNative(): BeneathNative | null {
  if (cached !== undefined) { return cached; }
  cached = null;
  if (process.platform !== "linux") { return cached; }
  try {
    const lib = dlopen("libc.so.6", {
      open: { returns: "i32", args: ["cstring", "i32",], },
      openat2: { returns: "i32", args: ["i32", "cstring", "ptr", "u64",], },
      read: { returns: "i64", args: ["i32", "ptr", "u64",], },
      write: { returns: "i64", args: ["i32", "ptr", "u64",], },
      ftruncate: { returns: "i32", args: ["i32", "i64",], },
      close: { returns: "i32", args: ["i32",], },
    },);

    cached = lib.symbols as unknown as BeneathNative;
  } catch {
    cached = null;
  }

  return cached;
}

/** The loaded table, or null when the hardened path is off/unavailable. */
function active(): BeneathNative | null {
  if (forced === false) { return null; }
  return loadNative();
}

/**
 * Split a pre-resolved bridge target into the real root plus the relative
 * leaf the hardened open takes. Null means "use the legacy path".
 * @param root - the sandbox root the bridge is confined to.
 * @param resolved - the pre-open `resolveWithinScope` result.
 */
export async function beneathTarget(
  root: string,
  resolved: string,
): Promise<{ rootReal: string; rel: string } | null> {
  let rootReal: string;
  try {
    rootReal = await fsPromises.realpath(root,);
  } catch {
    return null;
  }

  const rel = relative(rootReal, resolved,);
  if (rel === "" || isAbsolute(rel,) || rel === ".." || rel.startsWith(`..${sep}`,)) { return null; }
  return { rootReal, rel, };
}

/** Pack `struct open_how` for one leaf open. */
function packHow(flags: number, mode: number,): Uint8Array {
  const how = new Uint8Array(OPEN_HOW_BYTES,);
  const view = new DataView(how.buffer,);
  view.setBigUint64(0, BigInt(flags,), true,);
  view.setBigUint64(8, BigInt(mode,), true,);
  view.setBigUint64(16, BigInt(RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS,), true,);
  return how;
}

/** Open the leaf beneath `dirfd`: existing for reads, create-only fallback for writes. */
function openLeaf(native: BeneathNative, dirfd: number, rel: string, mode: "read" | "write",): number {
  if (mode === "read") {
    return native.openat2(dirfd, rel, packHow(O_CLOEXEC, 0,), OPEN_HOW_BYTES,);
  }

  const existing = native.openat2(dirfd, rel, packHow(O_RDWR | O_CLOEXEC, 0,), OPEN_HOW_BYTES,);
  if (existing >= 0) { return existing; }
  return native.openat2(dirfd, rel, packHow(O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, CREATE_MODE,), OPEN_HOW_BYTES,);
}

/**
 * Run `use` with a beneath-confined descriptor for `rel`, closing
 * everything after. Null on any native failure or when `use` refuses —
 * the caller falls back to the legacy path in all these cases.
 */
export async function withBeneathFd<T,>(
  rootReal: string,
  rel: string,
  mode: "read" | "write",
  use: (fd: number,) => Promise<T | null>,
): Promise<T | null> {
  const native = active();
  if (native === null) { return null; }
  let dirfd = -1;
  let fd = -1;
  try {
    dirfd = native.open(rootReal, O_DIRECTORY | O_NOFOLLOW | O_PATH | O_CLOEXEC,);
    if (dirfd < 0) { return null; }
    fd = openLeaf(native, dirfd, rel, mode,);
    if (fd < 0) { return null; }
    return await use(fd,);
  } catch {
    return null;
  } finally {
    if (fd >= 0) { native.close(fd,); }
    if (dirfd >= 0) { native.close(dirfd,); }
  }
}

/**
 * Read up to `maxBytes` from `fd`. Null when capped (the caller falls back
 * so the legacy path reports the exact size) or on any read failure.
 */
export function readFdUpto(fd: number, maxBytes: number,): Buffer | null {
  const native = active();
  if (native === null) { return null; }
  const buf = Buffer.alloc(maxBytes + 1,);
  let total = 0;
  while (true) {
    const view = buf.subarray(total,);
    const n = native.read(fd, view, view.byteLength,);
    if (n < 0n) { return null; }
    if (n === 0n) { break; }
    total += Number(n,);
    if (total > maxBytes) { return null; }
  }

  return buf.subarray(0, total,);
}

/** Truncate `fd` and write every byte. False on any failure — caller falls back. */
export function writeFdTruncated(fd: number, data: Uint8Array,): boolean {
  const native = active();
  if (native === null) { return false; }
  if (native.ftruncate(fd, 0,) !== 0) { return false; }
  let offset = 0;
  while (offset < data.length) {
    const view = data.subarray(offset,);
    const n = native.write(fd, view, view.byteLength,);
    if (n <= 0n) { return false; }
    offset += Number(n,);
  }

  return true;
}
