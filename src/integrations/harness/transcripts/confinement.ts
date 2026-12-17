// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Path confinement + secret deny + size caps for external transcript reads. */
import { createHash, } from "node:crypto";
import { realpathSync, statSync, } from "node:fs";
import { basename, isAbsolute, resolve, sep, } from "node:path";
import { isSecretBasename, } from "../env-scrub";

export const DEFAULT_MAX_BYTES = 1024 * 1024;
export const HARD_MAX_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_TURNS = 200;
export const DEFAULT_MAX_LINE_BYTES = 256 * 1024;
export const DEFAULT_MAX_JSON_DEPTH = 32;

/** Refusal for unsafe transcript path access. */
export class TranscriptPathError extends Error {
  readonly code = "transcript_path_denied";
  constructor(message: string,) {
    super(message,);
    this.name = "TranscriptPathError";
  }
}

function hasDotDot(path: string,): boolean {
  return path.split(/[\\/]+/,).includes("..",);
}

function isDeniedTranscriptBasename(path: string,): boolean {
  if (isSecretBasename(path,)) { return true; }
  const base = basename(path.replaceAll("\\", "/",),).toLowerCase();
  // Plan-required denies: auth.json, key/token stores, .env/keys/tokens.
  if (base === "auth.json" || base === "credentials.json" || base === "secrets.json") { return true; }
  if (
    /(^|[._-])(token|tokens|secret|secrets|apikey|api_key|private[_-]?key|credential|credentials)([._-]|$)/.test(base,)
  ) {
    return true;
  }

  return false;
}

/** Resolve + realpath an existing directory root; fail closed.
 * @throws {TranscriptPathError} When root is invalid, missing, or not a directory.
 */
export function resolveAllowedRoot(root: string,): string {
  if (typeof root !== "string" || root.trim() === "" || !isAbsolute(root,)) {
    throw new TranscriptPathError("transcript root must be an absolute path",);
  }

  if (hasDotDot(root,)) {
    throw new TranscriptPathError("transcript root must not contain '..'",);
  }

  let real: string;
  try {
    real = realpathSync(resolve(root,),);
  } catch {
    throw new TranscriptPathError("transcript root does not exist",);
  }

  const st = statSync(real,);
  if (!st.isDirectory()) {
    throw new TranscriptPathError("transcript root is not a directory",);
  }

  return real;
}

/** True when `target` is `root` or a descendant of `root`. */
function isInside(root: string, target: string,): boolean {
  return target === root || target.startsWith(`${root}${sep}`,);
}

/** Assert locator is a real file inside a real allowed root and not a secret. Returns realpath + size.
 * @throws {TranscriptPathError} When locator is invalid, outside root, secret, missing, or too large.
 */
export function resolveAllowedTranscriptFile(
  root: string,
  locator: string,
  maxBytes: number,
): { realRoot: string; realPath: string; sizeBytes: number; mtimeMs: number } {
  const realRoot = resolveAllowedRoot(root,);
  if (typeof locator !== "string" || locator.trim() === "" || !isAbsolute(locator,)) {
    throw new TranscriptPathError("transcript locator must be an absolute path",);
  }

  if (hasDotDot(locator,)) {
    throw new TranscriptPathError("transcript locator must not contain '..'",);
  }

  if (isDeniedTranscriptBasename(locator,)) {
    throw new TranscriptPathError("transcript locator names a denied secret file",);
  }

  let realPath: string;
  try {
    realPath = realpathSync(resolve(locator,),);
  } catch {
    throw new TranscriptPathError("transcript locator does not exist",);
  }

  if (!isInside(realRoot, realPath,)) {
    throw new TranscriptPathError("transcript locator is outside the allowed root",);
  }

  const st = statSync(realPath,);
  if (!st.isFile()) {
    throw new TranscriptPathError("transcript locator is not a regular file",);
  }

  if (isDeniedTranscriptBasename(realPath,)) {
    throw new TranscriptPathError("transcript locator resolves to a denied secret file",);
  }

  if (maxBytes > 0 && st.size > maxBytes) {
    throw new TranscriptPathError(`transcript file exceeds maxBytes (${st.size} > ${maxBytes})`,);
  }

  return { realRoot, realPath, sizeBytes: st.size, mtimeMs: st.mtimeMs, };
}

/** Confinement for DB-backed sources: realpath + root + secret deny, no content-size cap. */
export function resolveAllowedTranscriptDb(
  root: string,
  locator: string,
): { realRoot: string; realPath: string; sizeBytes: number; mtimeMs: number } {
  return resolveAllowedTranscriptFile(root, locator, 0,);
}

/** SHA-256 hex for a locator identity (never store raw secret content in hash id). */
export function hashLocator(kind: string, realPath: string,): string {
  return createHash("sha256",).update(`${kind}\n${realPath}`,).digest("hex",);
}

/** SHA-256 hex of normalized content. */
export function hashContent(content: string,): string {
  return createHash("sha256",).update(content,).digest("hex",);
}

/** Clamp requested limits to safe bounds. */
export function clampLimits(limits: { maxBytes?: number; maxTurns?: number },): { maxBytes: number; maxTurns: number } {
  const maxBytes = Math.max(1, Math.min(HARD_MAX_BYTES, Math.floor(limits.maxBytes ?? DEFAULT_MAX_BYTES,),),);
  const maxTurns = Math.max(1, Math.min(10_000, Math.floor(limits.maxTurns ?? DEFAULT_MAX_TURNS,),),);
  return { maxBytes, maxTurns, };
}
