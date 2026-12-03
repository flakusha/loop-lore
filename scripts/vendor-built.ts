// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Binary-only opt-in vendor path used by vendor.ts when [vendor.<name>.built]
// is declared. Download and unpack run under the OS temp root; only declared
// files land in vendor/<name>/. No source build, clone or patch happens here.

import { createHash, } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";

const SHA256 = /^[0-9a-f]{64}$/i;

export type BuiltArchive = "zip" | "tar.gz";

/** Archive member -> destination under vendor/<name>/; a string maps to itself. */
export interface VendorBuilt {
  url: string;
  sha256: string;
  archive: BuiltArchive;
  files: [string, string,][];
}

/** Injectable download/unpack keeps the sync path deterministic in tests. */
export interface VendorBuiltIO {
  download(url: string, archive: string,): void;
  unpack(archive: string, staging: string, kind: BuiltArchive,): void;
}

export interface BuiltResult {
  name: string;
  status: "converged" | "needs-sync" | "refused";
  detail: string;
}

interface BuiltSource {
  name: string;
  built?: VendorBuilt;
}

function builtPath(value: unknown, field: string,): string {
  if (
    typeof value !== "string" || value.length === 0 || value.includes("\\",) || value.startsWith("/",) ||
    /^[A-Za-z]:/.test(value,)
  ) {
    throw new Error(`invalid ${field}: ${JSON.stringify(value,)} (safe relative archive path required)`,);
  }
  const path = value.endsWith("/",) ? value.slice(0, -1,) : value;
  if (path.split("/",).some((part,) => part === "" || part === "." || part === "..")) {
    throw new Error(`invalid ${field}: ${JSON.stringify(value,)} (no absolute paths or ".." traversal)`,);
  }
  return path;
}

function builtFiles(value: unknown, field: string,): [string, string,][] {
  if (!Array.isArray(value,) || value.length === 0) {
    throw new Error(`invalid ${field}: expected a non-empty array of archive paths`,);
  }
  return value.map((item,) => {
    if (typeof item === "string") {
      const path = builtPath(item, field,);
      return [path, path,];
    }
    if (Array.isArray(item,) && item.length === 2 && typeof item[0] === "string" && typeof item[1] === "string") {
      return [builtPath(item[0], field,), builtPath(item[1], field,),];
    }
    throw new Error(`invalid ${field}: expected "path" or ["archive/path", "vendor/path"]`,);
  },);
}

/** Strictly validate an optional [vendor.<name>.built] table. */
export function parseBuilt(raw: unknown, name: string,): VendorBuilt {
  const field = `vendor.${name}.built`;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw,)) {
    throw new Error(`invalid ${field}: expected a table`,);
  }
  const entry = raw as Record<string, unknown>;
  if (typeof entry.url !== "string" || !/^https:\/\/\S+$/.test(entry.url,)) {
    throw new Error(`invalid ${field}.url: ${JSON.stringify(entry.url,)} (expected an HTTPS URL)`,);
  }
  if (typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256,)) {
    throw new Error(`invalid ${field}.sha256: ${JSON.stringify(entry.sha256,)} (expected 64 hex chars)`,);
  }
  let archive: BuiltArchive;
  if (entry.archive === undefined) {
    const path = new URL(entry.url,).pathname.toLowerCase();
    if (path.endsWith(".zip",)) { archive = "zip"; }
    else if (path.endsWith(".tar.gz",) || path.endsWith(".tgz",)) { archive = "tar.gz"; }
    else { throw new Error(`invalid ${field}.archive: cannot infer from url ${entry.url} (set "zip" or "tar.gz")`,); }
  } else if (entry.archive === "zip" || entry.archive === "tar.gz") { archive = entry.archive; }
  else { throw new Error(`invalid ${field}.archive: ${JSON.stringify(entry.archive,)} (expected "zip" or "tar.gz")`,); }
  return {
    url: entry.url,
    sha256: entry.sha256.toLowerCase(),
    archive,
    files: builtFiles(entry.files, `${field}.files`,),
  };
}

/** Argument-array system tools only; no shell string is built from manifest data. */
export const defaultBuiltIO: VendorBuiltIO = {
  download(url, archive,) {
    const proc = Bun.spawnSync(["curl", "-fLsS", "-o", archive, url,], { stdout: "pipe", stderr: "pipe", },);
    if (proc.exitCode !== 0) {
      throw new Error(`built download failed: ${proc.stderr.toString().trim() || proc.stdout.toString().trim()}`,);
    }
  },
  unpack(archive, staging, kind,) {
    const argv = kind === "zip"
      ? process.platform === "win32"
        ? [
          "powershell.exe",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Expand-Archive",
          "-LiteralPath",
          archive,
          "-DestinationPath",
          staging,
          "-Force",
        ]
        : ["unzip", "-qq", archive, "-d", staging,]
      : ["tar", "-xzf", archive, "-C", staging,];
    const proc = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe", },);
    if (proc.exitCode !== 0) {
      throw new Error(`built unpack failed: ${proc.stderr.toString().trim() || proc.stdout.toString().trim()}`,);
    }
  },
};

export function resetHint(name: string,): string {
  return process.platform === "win32" ? `Remove-Item -Recurse -Force vendor\\${name}` : `rm -rf vendor/${name}`;
}

function builtInstalled(dir: string, built: VendorBuilt,): boolean {
  const marker = join(dir, ".built-sha256",);
  if (!existsSync(marker,) || readFileSync(marker, "utf8",).trim() !== built.sha256) { return false; }
  return built.files.every(([, dest,],) => existsSync(join(dir, dest,),));
}

/** Converge a binary-only source: download, verify, copy declared files, mark. */
export function ensureBuilt(root: string, source: BuiltSource, dryRun: boolean, io: VendorBuiltIO,): BuiltResult {
  const built = source.built!;
  const dir = join(root, "vendor", source.name,);
  const result = (status: BuiltResult["status"], detail: string,): BuiltResult => ({
    name: source.name,
    status,
    detail,
  });
  if (existsSync(dir,) && !statSync(dir,).isDirectory()) {
    return result("refused", `vendor/${source.name} is not a directory; ${resetHint(source.name,)} then sync`,);
  }
  if (builtInstalled(dir, built,)) {
    return result("converged", `prebuilt sha256 ${built.sha256} already installed`,);
  }
  if (existsSync(join(dir, ".git",),)) {
    return result("refused", `vendor/${source.name} is a git checkout; ${resetHint(source.name,)} then sync`,);
  }
  if (dryRun) {
    return result(
      "needs-sync",
      `would download ${built.url} (sha256 ${built.sha256}) and extract ${built.files.length} file(s) into vendor/${source.name}`,
    );
  }
  const temp = mkdtempSync(join(tmpdir(), `loop-lore-vendor-${source.name}-`,),);
  try {
    const archive = join(temp, `release.${built.archive}`,);
    io.download(built.url, archive,);
    const actual = createHash("sha256",).update(readFileSync(archive,),).digest("hex",);
    if (actual !== built.sha256) {
      return result("refused", `built sha256 mismatch: expected ${built.sha256}, got ${actual}; nothing extracted`,);
    }
    const staging = join(temp, "unpack",);
    mkdirSync(staging,);
    io.unpack(archive, staging, built.archive,);
    mkdirSync(dir, { recursive: true, },);
    for (const [member, dest,] of built.files) {
      const from = join(staging, member,);
      if (!existsSync(from,)) { throw new Error(`vendor ${source.name}: built file ${member} missing from archive`,); }
      const to = join(dir, dest,);
      mkdirSync(dirname(to,), { recursive: true, },);
      cpSync(from, to, lstatSync(from,).isDirectory() ? { recursive: true, } : {},);
    }
    writeFileSync(join(dir, ".built-sha256",), `${built.sha256}\n`,);
    return result("converged", `prebuilt sha256 ${built.sha256} installed (${built.files.length} file(s))`,);
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3, },);
  }
}
