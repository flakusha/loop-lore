// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 305
// ponytail: cohesive pin-validation + staged-swap module; 302 code lines, split if a second concern joins it.

// Binary-only opt-in vendor path used by vendor.ts when [[vendor.<name>.built]]
// pins are declared. parseBuilt validates every pin and selectBuilt collapses
// them to the one for this host (or explicit backend). Download and unpack run
// under the OS temp root; only declared files land in vendor/<name>/. No source
// build, clone or patch happens here.

import { createHash, } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, } from "node:path";
import { appTmpRoot, } from "../src/test-utils/tmp-root";

const SHA256 = /^[0-9a-f]{64}$/i;

// ponytail: one ceiling for the archive and each declared member (1 GiB); raise
// only when a real prebuilt pin legitimately exceeds it.
export const MAX_VENDOR_BYTES = 1024 * 1024 * 1024;

export type BuiltArchive = "zip" | "tar.gz";

// Same vocabulary as vendor-build.ts plus cuda (prebuilt-only); importing it cycles.
export const BUILT_BACKENDS = ["cpu", "vulkan", "cuda", "metal",] as const;
export type BuiltBackend = (typeof BUILT_BACKENDS)[number];

const PLATFORMS = new Set<NodeJS.Platform>([
  "aix",
  "android",
  "cygwin",
  "darwin",
  "freebsd",
  "haiku",
  "linux",
  "netbsd",
  "openbsd",
  "sunos",
  "win32",
],);
const ARCHES = new Set<NodeJS.Architecture>([
  "arm",
  "arm64",
  "ia32",
  "loong64",
  "mips",
  "ppc64",
  "riscv64",
  "s390x",
  "x64",
],);

/** Archive member -> destination under vendor/<name>/; a string maps to itself. */
export interface VendorBuilt {
  os: NodeJS.Platform;
  arch: NodeJS.Architecture;
  backend?: BuiltBackend;
  url: string;
  sha256: string;
  archive: BuiltArchive;
  files: [string, string,][];
}

/** Host selection; tests inject platform/arch, the CLI adds an explicit backend. */
export interface BuiltSelector {
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  backend?: BuiltBackend;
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
  /** Repo-relative installed binary path, for built sources. */
  binaryPath?: string;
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

/** Strictly validate [[vendor.<name>.built]] pins; every field error is indexed. */
export function parseBuilt(raw: unknown, name: string,): VendorBuilt[] {
  const field = `vendor.${name}.built`;
  if (!Array.isArray(raw,) || raw.length === 0) {
    throw new Error(`invalid ${field}: expected a non-empty array of built tables`,);
  }
  const seen = new Set<string>();
  const plain = new Set<string>();
  return raw.map((item, index,) => {
    const at = `${field}[${index}]`;
    if (item === null || typeof item !== "object" || Array.isArray(item,)) {
      throw new Error(`invalid ${at}: expected a table`,);
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.os !== "string" || !PLATFORMS.has(entry.os as NodeJS.Platform,)) {
      throw new Error(`invalid ${at}.os: ${JSON.stringify(entry.os,)} (expected a Node platform value)`,);
    }
    if (typeof entry.arch !== "string" || !ARCHES.has(entry.arch as NodeJS.Architecture,)) {
      throw new Error(`invalid ${at}.arch: ${JSON.stringify(entry.arch,)} (expected a Node arch value)`,);
    }
    let backend: BuiltBackend | undefined;
    if (entry.backend !== undefined) {
      if (typeof entry.backend !== "string" || !BUILT_BACKENDS.includes(entry.backend as BuiltBackend,)) {
        throw new Error(`invalid ${at}.backend: ${JSON.stringify(entry.backend,)} (expected cpu|vulkan|cuda|metal)`,);
      }
      backend = entry.backend as BuiltBackend;
    }
    const pair = `${entry.os}/${entry.arch}`;
    if (seen.has(`${pair}/${backend ?? ""}`,) || plain.has(pair,)) {
      throw new Error(`invalid ${at}.os: duplicate pin for ${pair}${backend ? ` (${backend})` : ""}`,);
    }
    seen.add(`${pair}/${backend ?? ""}`,);
    if (backend === undefined) { plain.add(pair,); }
    if (typeof entry.url !== "string" || !/^https:\/\/\S+$/.test(entry.url,)) {
      throw new Error(`invalid ${at}.url: ${JSON.stringify(entry.url,)} (expected an HTTPS URL)`,);
    }
    if (typeof entry.sha256 !== "string" || !SHA256.test(entry.sha256,)) {
      throw new Error(`invalid ${at}.sha256: ${JSON.stringify(entry.sha256,)} (expected 64 hex chars)`,);
    }
    let archive: BuiltArchive;
    if (entry.archive === undefined) {
      const path = new URL(entry.url,).pathname.toLowerCase();
      if (path.endsWith(".zip",)) { archive = "zip"; }
      else if (path.endsWith(".tar.gz",) || path.endsWith(".tgz",)) { archive = "tar.gz"; }
      else { throw new Error(`invalid ${at}.archive: cannot infer from url ${entry.url} (set "zip" or "tar.gz")`,); }
    } else if (entry.archive === "zip" || entry.archive === "tar.gz") { archive = entry.archive; }
    else { throw new Error(`invalid ${at}.archive: ${JSON.stringify(entry.archive,)} (expected "zip" or "tar.gz")`,); }
    return {
      os: entry.os as NodeJS.Platform,
      arch: entry.arch as NodeJS.Architecture,
      backend,
      url: entry.url,
      sha256: entry.sha256.toLowerCase(),
      archive,
      files: builtFiles(entry.files, `${at}.files`,),
    };
  },);
}

/** Collapse validated pins to the one for this host, or an explicit backend. */
export function selectBuilt(
  entries: VendorBuilt[],
  name: string,
  selector: BuiltSelector,
): VendorBuilt {
  const matches = entries.filter((entry,) => entry.os === selector.platform && entry.arch === selector.arch);
  let found: VendorBuilt | undefined;
  if (selector.backend !== undefined) {
    found = matches.find((entry,) => entry.backend === selector.backend);
  } else if (matches.length === 1) {
    found = matches[0];
  } else if (matches.length > 1) {
    const fallback = selector.platform === "darwin" ? "metal" : "vulkan";
    found = matches.find((entry,) => entry.backend === fallback);
  }
  if (found !== undefined) { return found; }
  const available = entries.map((entry,) => `${entry.os}/${entry.arch}${entry.backend ? ` ${entry.backend}` : ""}`)
    .join(", ",);
  const want = `${selector.platform}/${selector.arch}${selector.backend ? ` (backend ${selector.backend})` : ""}`;
  throw new Error(
    `vendor.${name}.built: no pin for ${want}; available: ${available}; pass --backend <cpu|vulkan|cuda|metal> or use bun run vendor:build`,
  );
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

// First declared destination is the binary; keep separator stable across hosts.
function builtBinaryPath(name: string, built: VendorBuilt,): string {
  return ["vendor", name, ...built.files[0]![1].split("/",),].join("/",);
}

function builtInstalled(dir: string, built: VendorBuilt,): boolean {
  const marker = join(dir, ".built-sha256",);
  if (!existsSync(marker,) || readFileSync(marker, "utf8",).trim() !== built.sha256) { return false; }
  return built.files.every(([, dest,],) => existsSync(join(dir, dest,),));
}

/** Converge a binary-only source: download, verify, stage declared files, publish. */
export function ensureBuilt(root: string, source: BuiltSource, dryRun: boolean, io: VendorBuiltIO,): BuiltResult {
  const built = source.built!;
  const dir = join(root, "vendor", source.name,);
  const result = (status: BuiltResult["status"], detail: string,): BuiltResult => ({
    name: source.name,
    status,
    detail,
    binaryPath: builtBinaryPath(source.name, built,),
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
  const temp = mkdtempSync(join(appTmpRoot("vendor",), `built-${source.name}-`,),);
  let stage: string | undefined;
  try {
    const archive = join(temp, `release.${built.archive}`,);
    io.download(built.url, archive,);
    const archiveSize = statSync(archive,).size;
    if (archiveSize > MAX_VENDOR_BYTES) {
      return result(
        "refused",
        `built archive too large (${archiveSize} bytes > ${MAX_VENDOR_BYTES}); nothing extracted`,
      );
    }
    const actual = createHash("sha256",).update(readFileSync(archive,),).digest("hex",);
    if (actual !== built.sha256) {
      return result("refused", `built sha256 mismatch: expected ${built.sha256}, got ${actual}; nothing extracted`,);
    }
    const staging = join(temp, "unpack",);
    mkdirSync(staging,);
    io.unpack(archive, staging, built.archive,);
    mkdirSync(dirname(dir,), { recursive: true, },);
    stage = mkdtempSync(join(dirname(dir,), `.vendor-stage-${source.name}-`,),);
    for (const [member, dest,] of built.files) {
      const from = join(staging, member,);
      if (!existsSync(from,)) { throw new Error(`vendor ${source.name}: built file ${member} missing from archive`,); }
      const info = statSync(from,);
      if (!info.isDirectory() && info.size > MAX_VENDOR_BYTES) {
        return result(
          "refused",
          `vendor ${source.name}: built file ${member} too large (${info.size} bytes > ${MAX_VENDOR_BYTES}); nothing installed`,
        );
      }
      const to = join(stage, dest,);
      mkdirSync(dirname(to,), { recursive: true, },);
      cpSync(from, to, info.isDirectory() ? { recursive: true, } : {},);
    }
    writeFileSync(join(stage, ".built-sha256",), `${built.sha256}\n`,);
    const backup = existsSync(dir,) ? `${stage}-old` : undefined;
    if (backup !== undefined) { renameSync(dir, backup,); }
    try {
      renameSync(stage, dir,);
      stage = undefined;
    } catch (error) {
      if (backup !== undefined && !existsSync(dir,)) { renameSync(backup, dir,); }
      throw error;
    }
    if (backup !== undefined) { rmSync(backup, { recursive: true, force: true, maxRetries: 3, },); }
    return result("converged", `prebuilt sha256 ${built.sha256} installed (${built.files.length} file(s))`,);
  } finally {
    if (stage !== undefined) { rmSync(stage, { recursive: true, force: true, maxRetries: 3, },); }
    rmSync(temp, { recursive: true, force: true, maxRetries: 3, },);
  }
}
