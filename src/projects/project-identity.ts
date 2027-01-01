// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Stable project identity (moved from project-service.ts): tracked id file
 * at the master toplevel > git-config cache > minted UUID > hash fallback.
 */
import { createHash, randomUUID, } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { isRecord, jsonParseOr, safeJsonStringify, } from "../utils";
import { probeGit, } from "./project-git-facts";

/** Deterministic identity key for a common dir (per-machine path hash). */
export function projectIdFor(commonDir: string,): string {
  return `prj_${createHash("sha256",).update(commonDir,).digest("hex",).slice(0, 16,)}`;
}

/** Tracked project-identity file at the master repo root (D-4). */
export const PROJECT_ID_FILE = ".loop-lore-project";

const PROJECT_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Fits one-line JSON v1 ({v,id,createdAt}) plus unknown-field headroom.
const PROJECT_ID_FILE_MAX_BYTES = 1024;
const PROJECT_ID_FILE_VERSION = 1;

/** Repo toplevel for `cwd`, or null (bare repo / not a checkout). */
function repoToplevel(cwd: string,): string | null {
  try {
    const toplevel = probeGit(["rev-parse", "--show-toplevel",], cwd,);
    return toplevel === "" ? null : toplevel;
  } catch {
    return null;
  }
}

/** Bounded read: legacy bare UUID or JSON v1 ({v:1,id}); other versions/garbage read as absent. */
function readTrackedProjectId(toplevel: string,): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(join(toplevel, PROJECT_ID_FILE,), "r",);
    if (fstatSync(fd,).size > PROJECT_ID_FILE_MAX_BYTES) { return null; }
    const buf = Buffer.alloc(PROJECT_ID_FILE_MAX_BYTES,);
    const read = readSync(fd, buf, 0, PROJECT_ID_FILE_MAX_BYTES, 0,);
    const text = buf.toString("utf8", 0, read,).trim();
    if (PROJECT_ID_UUID_RE.test(text,)) { return text; }
    const parsed: unknown = jsonParseOr<unknown>(text, null,);
    if (!isRecord(parsed,) || parsed.v !== PROJECT_ID_FILE_VERSION) { return null; }
    return typeof parsed.id === "string" && PROJECT_ID_UUID_RE.test(parsed.id,) ? parsed.id : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { closeSync(fd,); }
  }
}

/** Best-effort tracked id write; false when the checkout is unwritable. */
function writeTrackedProjectId(toplevel: string, id: string,): boolean {
  try {
    const body = safeJsonStringify({ v: PROJECT_ID_FILE_VERSION, id, createdAt: new Date().toISOString(), },);
    if (!body.ok) { return false; }
    writeFileSync(join(toplevel, PROJECT_ID_FILE,), `${body.value}\n`, "utf8",);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stable project id (A§1.1, D-4): resolution order is tracked file
 * (`PROJECT_ID_FILE` at the master toplevel — travels with clone/fetch,
 * so machines agree) > git-config cache (`loop-lore.projectId` in the
 * common dir) > mint a UUID into BOTH > hash `identityKey` fallback.
 * Every store is best-effort and never fails the sync; a bare repo (no
 * toplevel) skips the tracked file and uses config/hash only. The hash
 * `identityKey` remains machine-local (common-dir path). Writes emit
 * JSON v1; legacy bare-UUID files still read as their id.
 */
export function resolveProjectId(commonDir: string, cwd: string,): { id: string; identityKey: string } {
  const identityKey = projectIdFor(commonDir,);
  const configFile = join(commonDir, "config",);
  const toplevel = repoToplevel(cwd,);

  const tracked = toplevel === null ? null : readTrackedProjectId(toplevel,);
  if (tracked !== null) {
    try {
      probeGit(["config", "--file", configFile, "loop-lore.projectId", tracked,], cwd,);
    } catch {
      // Cache refresh is best-effort; the tracked id already won.
    }

    return { id: tracked, identityKey, };
  }

  let stored: string | null = null;
  try {
    const value = probeGit(["config", "--file", configFile, "--get", "loop-lore.projectId",], cwd,).trim();
    if (value !== "" && value.length <= 128 && !/\s/.test(value,)) { stored = value; }
  } catch {
    // Absent/unreadable: fall through to minting.
  }

  if (stored !== null) {
    if (toplevel !== null && PROJECT_ID_UUID_RE.test(stored,)) {
      writeTrackedProjectId(toplevel, stored,);
    }

    return { id: stored, identityKey, };
  }

  const minted = randomUUID();
  let configStored = false;
  try {
    probeGit(["config", "--file", configFile, "loop-lore.projectId", minted,], cwd,);
    configStored = true;
  } catch {
    // Tracked write below may still carry the minted id.
  }

  const trackedStored = toplevel !== null && writeTrackedProjectId(toplevel, minted,);
  if (configStored || trackedStored) { return { id: minted, identityKey, }; }
  return { id: identityKey, identityKey, };
}
