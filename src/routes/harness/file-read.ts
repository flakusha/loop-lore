// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only content of one sandbox file (`GET /harness/runs/:runId/file`).
 * The same escape rules as the listing in ./files.ts apply — `..` segments,
 * absolute paths and anything whose real path leaves the sandbox are refused —
 * plus two content guards: the read is capped at {@link MAX_READ_BYTES} and
 * binary payloads are refused instead of dumped.
 */

import fs, { promises as fsPromises, } from "node:fs";
import { isAbsolute, resolve, sep, } from "node:path";
import type { HarnessRunRecord, } from "../../harness/types";
import { isWithin, } from "../../utils/is-within";
import { ErrorCode, HttpStatus, type HttpStatusCode, } from "../http-utils";
import { sandboxRootForRun, } from "./files";

/** Hard byte ceiling on one file read; larger files come back truncated. */
export const MAX_READ_BYTES = 64 * 1024;

/** Prefix sampled for the NUL-byte binary sniff, in bytes. */
const BINARY_SNIFF_BYTES = 8 * 1024;

/** Successful `/file` response body. */
export interface SandboxFileReadBody {
  /** Repo-relative path from the sandbox root, `/`-separated. */
  path: string;
  text: string;
  /** True when the file was larger than {@link MAX_READ_BYTES}. */
  truncated: boolean;
}

/** Why a file read refused to run (route maps each to an HTTP status). */
export type SandboxFileReadError =
  | { kind: "no-run" }
  | { kind: "no-sandbox" }
  | { kind: "escape" }
  | { kind: "not-found" }
  | { kind: "is-dir" }
  | { kind: "binary" }
  | { kind: "io"; message: string };

/**
 * Read one file inside the sandbox, capped and binary-refused.
 * @param root - absolute sandbox root.
 * @param relPath - requested file, relative to the sandbox root.
 * @returns the decoded text with a truncation flag, or the refusal.
 */
export async function readSandboxFile(
  root: string,
  relPath: string,
): Promise<SandboxFileReadBody | SandboxFileReadError> {
  if (isAbsolute(relPath,) || relPath.split(/[\\/]/,).includes("..",)) {
    return { kind: "escape", };
  }

  // Same lookup contract as the listing: the literal path first, then a
  // separator retry for a Windows-authored request against a POSIX server.
  const candidates = [relPath,];
  if (relPath.includes("\\",)) { candidates.push(relPath.replaceAll("\\", "/",),); }

  let failure: unknown;
  for (const candidate of candidates) {
    const abs = resolve(root, candidate,);
    if (!isWithin(root, abs,)) {
      return { kind: "escape", };
    }

    let info;
    try {
      info = await fsPromises.stat(abs,);
    } catch (error: unknown) {
      failure = error;
      continue;
    }

    if (info.isDirectory()) { return { kind: "is-dir", }; }
    return readCapped(abs, relPath,);
  }

  if (
    failure instanceof Error &&
    ((failure as NodeJS.ErrnoException).code === "ENOENT" ||
      (failure as NodeJS.ErrnoException).code === "ENOTDIR")
  ) {
    // ENOTDIR: a file component where a directory was requested — same
    // "there is nothing there" contract as the listing.
    return { kind: "not-found", };
  }

  if (failure === undefined) { return { kind: "not-found", }; }

  return { kind: "io", message: failure instanceof Error ? failure.message : String(failure,), };
}

/**
 * Read at most {@link MAX_READ_BYTES} bytes of one file, refusing binaries.
 * @param abs - absolute file path inside the sandbox.
 * @param relPath - the repo-relative path echoed back on success.
 * @returns the capped body, or the refusal.
 */
async function readCapped(
  abs: string,
  relPath: string,
): Promise<SandboxFileReadBody | SandboxFileReadError> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fsPromises.open(abs, "r",);
  } catch (error: unknown) {
    if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "not-found", };
    }

    return { kind: "io", message: error instanceof Error ? error.message : String(error,), };
  }

  try {
    // One extra byte separates "exactly the cap" from "over it".
    const buf = Buffer.alloc(MAX_READ_BYTES + 1,);
    const { bytesRead, } = await handle.read(buf, 0, buf.length, 0,);
    const sampled = buf.subarray(0, Math.min(bytesRead, BINARY_SNIFF_BYTES,),);
    if (sampled.includes(0,)) { return { kind: "binary", }; }

    return {
      path: toPosix(relPath,),
      // Decode at most the cap even when the extra sentinel byte was read;
      // the surplus byte only distinguishes "exactly the cap" from "over it".
      text: buf.toString("utf8", 0, Math.min(bytesRead, MAX_READ_BYTES,),),
      truncated: bytesRead > MAX_READ_BYTES,
    };
  } catch (error: unknown) {
    return { kind: "io", message: error instanceof Error ? error.message : String(error,), };
  } finally {
    // A close failure cannot affect the bytes already read, so it is ignored.
    await handle.close().catch(() => {/* noop */},);
  }
}

/**
 * Resolve a run's sandbox file read end-to-end (route body): the same run lookup
 * and the same sandbox-root resolver as the listing, so the two endpoints can
 * never disagree on what a run may read.
 * @param opts - run id fetcher, repo root, and the requested file path.
 * @returns the capped read, or the refusal.
 */
export async function harnessRunFile(opts: {
  runId: string;
  relPath: string;
  repoRoot: string;
  getRun: (runId: string,) => Promise<HarnessRunRecord | null>;
},): Promise<SandboxFileReadBody | SandboxFileReadError> {
  const record = await opts.getRun(opts.runId,);
  if (record === null) { return { kind: "no-run", }; }

  const root = await sandboxRootForRun(record, opts.repoRoot,);
  if (root === null) { return { kind: "no-sandbox", }; }

  return readSandboxFile(root, opts.relPath,);
}

/**
 * HTTP status for each file-read refusal: like the listing, `escape` and the
 * two content guards (`is-dir`, `binary`) are bad requests, missing
 * runs/sandboxes/files are not found, and an `io` failure is server-side.
 * @param refusal - the file-read refusal.
 * @returns the matching HTTP status.
 */
export function fileReadErrorStatus(refusal: SandboxFileReadError,): HttpStatusCode {
  switch (refusal.kind) {
    case "escape":
    case "is-dir":
    case "binary":
      return HttpStatus.BadRequest;
    case "no-run":
    case "no-sandbox":
    case "not-found":
      return HttpStatus.NotFound;
    case "io":
      return HttpStatus.InternalServerError;
  }
}

/**
 * The wire error code for a file-read refusal (same partitioning as the
 * status). Lives beside {@link fileReadErrorStatus} so the route stays a thin
 * adapter over this module.
 * @param refusal - the file-read refusal.
 * @returns the matching ErrorCode.
 */
export function fileReadErrorCode(refusal: SandboxFileReadError,): ErrorCode {
  switch (refusal.kind) {
    case "escape":
    case "is-dir":
    case "binary":
      return ErrorCode.BadRequest;
    case "no-run":
    case "no-sandbox":
    case "not-found":
      return ErrorCode.NotFound;
    case "io":
      return ErrorCode.ServerError;
  }
}

/** Windows separators have no place in wire paths. */
function toPosix(p: string,): string {
  return sep === "\\" ? p.split(sep,).join("/",) : p;
}
