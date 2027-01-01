// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { Glob, } from "bun";
import { join, } from "node:path";
import { HASHED_ASSET_PATTERN, } from "../content/hash-injection";
import { buildCacheControl, } from "./static-files";
import { getContentType, } from "./static-mime";

const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_FILES = 512;
const IMMUTABLE_MAX_AGE = 31536000;

interface HashedAssetFile {
  fullPath: string;
  key: string;
  size: number;
}

function collectHashedFiles(dir: string, out: HashedAssetFile[],): void {
  // dot: true matches readdirSync (dotfiles included); Glob scan only yields
  // regular files and may differ from Dirent.isFile on symlinks.
  const glob = new Glob("**/*",);

  for (const rel of glob.scanSync({ cwd: dir, onlyFiles: true, dot: true, },)) {
    if (!HASHED_ASSET_PATTERN.test(rel,)) { continue; }

    const fullPath = join(dir, rel,);
    out.push({
      fullPath,
      key: `/${rel.split("\\",).join("/",)}`,
      size: Bun.file(fullPath,).size,
    },);
  }
}

/**
 * Build Bun.serve static `routes` entries for content-hashed assets only.
 *
 * Bun matches `routes` before `fetch` and applies automatic ETag/304
 * handling, bypassing the gated request handler, so only provably public,
 * immutable-by-name (content-hashed) files are allowlisted here. Bodies are
 * identity bytes: a routes map cannot negotiate compressed variants, and
 * hashed assets are immutable, so identity is correct (just larger) while
 * the fetch path still serves compressed variants for everything else.
 *
 * Fail-soft: a missing/unreadable `publicDir`, an unreadable file, or caps
 * exceeded returns `{}` (the fetch handler then serves everything as
 * before). This function never throws.
 */
export async function buildStaticRoutes(
  publicDir: string,
  opts?: { maxBytes?: number; maxFiles?: number },
): Promise<Record<string, Response>> {
  const maxFiles = opts?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_BYTES;

  try {
    const files: HashedAssetFile[] = [];
    collectHashedFiles(publicDir, files,);
    files.sort((a, b,) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    if (files.length > maxFiles) { return {}; }

    let totalBytes = 0;

    for (const file of files) { totalBytes += file.size; }

    if (totalBytes > maxBytes) { return {}; }

    const routes: Record<string, Response> = {};

    for (const file of files) {
      routes[file.key] = new Response(await Bun.file(file.fullPath,).bytes(), {
        headers: {
          "Content-Type": getContentType(file.fullPath,),
          "Cache-Control": buildCacheControl(file.fullPath, IMMUTABLE_MAX_AGE,),
        },
      },);
    }

    return routes;
  } catch {
    return {};
  }
}
