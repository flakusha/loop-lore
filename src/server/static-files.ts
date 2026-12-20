// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { existsSync, readdirSync, readFileSync, statSync, } from "node:fs";
import { basename, join, normalize, } from "node:path";
import { HASHED_ASSET_PATTERN, } from "../content/hash-injection";
import { resolveAssetRoots, } from "./asset-roots";
import { ASSET_COPY_MANIFEST_NAME, } from "./init-asset-compression";
import { findCompressedVariant, getContentType, isCompressible, } from "./static-mime";

// Resolved per request, not at module load: the effective bind (which can
// derive a per-instance slug from the config port) is only stored during
// boot, after imports. A module-load snapshot would keep serving the
// checkout's `dist/` while compression writes per-instance assets.
function publicDir(): string {
  return resolveAssetRoots().publicDir;
}

function docsDir(): string {
  return resolveAssetRoots().docsDir;
}

/**
 * Compute a weak ETag from file mtime + size.
 * Weak ETag (W/"…") allows semantically equivalent variants (e.g. gzip vs br).
 * @param filePath - file path
 * @returns weak ETag string (e.g. `W/"1700000000000-12345"`).
 */
function computeEtag(filePath: string,): string {
  const stat = statSync(filePath,);
  return `W/"${stat.mtimeMs}-${stat.size}"`;
}

/**
 * Detect whether a file path contains a content hash (build output).
 * Uses the shared HASHED_ASSET_PATTERN from content/hash-injection.ts,
 * which matches bun's `name-<8-char-base32-hash>.ext` format.
 * @param filePath - file path
 * @returns `true` when the basename matches `<name>-<8-char hash>.<ext>`.
 */
function isHashedAsset(filePath: string,): boolean {
  const name = filePath.split("/",).pop() ?? "";
  return HASHED_ASSET_PATTERN.test(name,);
}

// Dev cache TTL. Prod: bump hashed files to IMMUTABLE_CACHE_MAX_AGE + immutable,
// non-hashed to 3600 (or no-cache). See injectContentHashes in build/compress.ts.
const STATIC_CACHE_MAX_AGE = 60;

/**
 * Build the Cache-Control header value for a static file response.
 * Hashed assets (content-hashed filenames) get long-lived immutable caching.
 * @param filePath - file path (checked for content-hash segment)
 * @param maxAge - cache lifetime in seconds (`<= 0` → `no-store`)
 * @returns Cache-Control header value.
 */
function buildCacheControl(filePath: string, maxAge: number,): string {
  if (maxAge <= 0) { return "no-store"; }
  if (isHashedAsset(filePath,)) { return "public, max-age=31536000, immutable"; }
  return `public, max-age=${maxAge}`;
}

/**
 * Serve a static file with optional compressed variant, cache headers, and ETag.
 * Shared between docs path and public path serving.
 * @param fullPath - absolute file path on disk
 * @param acceptEncoding - `Accept-Encoding` header value (may be empty)
 * @param ifNoneMatch - `If-None-Match` header value (may be null)
 * @param cacheMaxAge - cache lifetime in seconds (default `STATIC_CACHE_MAX_AGE`)
 * @returns `Response` with file body (200) or 304 when ETag matches.
 */
function respondWithFile(
  fullPath: string,
  acceptEncoding: string,
  ifNoneMatch: string | null,
  cacheMaxAge = STATIC_CACHE_MAX_AGE,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": getContentType(fullPath,),
  };

  // Vary is required for every compressible representation, not just this
  // request's match: a cached identity response must not hide a variant.
  if (isCompressible(fullPath,)) { headers["Vary"] = "Accept-Encoding"; }
  const variant = findCompressedVariant(fullPath, acceptEncoding,);
  headers["Cache-Control"] = buildCacheControl(fullPath, cacheMaxAge,);

  // Determine the actual serving path (compressed variant takes precedence)
  const servePath = variant ? variant.path : fullPath;

  const etag = computeEtag(servePath,);
  headers["ETag"] = etag;

  // Short-circuit 304 when the client's cached representation matches.
  // RFC 7232: If-None-Match may be a comma-separated ETag list or "*".
  // Strict string match is safe here because the server emits a single
  // weak ETag (W/"mtime-size") per resource; the browser echoes that
  // exact string back, so weak comparison would be a no-op.
  if (
    ifNoneMatch &&
    (ifNoneMatch === "*" ||
      ifNoneMatch.split(",",).some((candidate,) => candidate.trim() === etag))
  ) {
    return new Response(null, { status: 304, headers: { ...headers, "Content-Length": "0", }, },);
  }

  if (variant) {
    headers["Content-Encoding"] = variant.encoding;
  }

  // Bun.file streams the body off the event loop and sets Content-Length;
  // the ETag stat above already established the path exists.
  return new Response(Bun.file(servePath,), { headers, },);
}

/**
 * @param url - parsed request URL
 * @param request - incoming request (used for headers)
 * @param docs - resolved docs configuration
 * @param docs.enabled - whether docs serving is enabled (default: enabled)
 * @param docs.public - optional whitelist of allowed top-level doc sections
 * @returns served `Response`, or `null` when the URL is not under `/docs/`, docs are disabled, or path traversal is detected.
 */
export function handleDocsRequest(
  url: URL,
  request: Request,
  docs: { enabled?: boolean; public?: string[] },
): Response | null {
  if (docs.enabled === false) { return null; }
  if (url.pathname === "/docs") {
    return new Response(null, { status: 302, headers: { Location: "/docs/", }, },);
  }

  if (!url.pathname.startsWith("/docs/",)) { return null; }

  let docPath = url.pathname.slice(5,);
  const section = docPath.replace(/^\//, "",).split("/", 1,)[0] || "index";

  if (docs.public && docs.public.length > 0 && !docs.public.includes(section,)) {
    return new Response("Documentation not found", { status: 404, },);
  }

  if (docPath === "" || docPath.endsWith("/",)) {
    docPath += "index.html";
  }

  const docsPath = docsDir();
  let fullPath = normalize(join(docsPath, docPath,),);

  if (!existsSync(fullPath,)) {
    const htmlPath = `${fullPath}.html`;
    if (existsSync(htmlPath,)) {
      fullPath = htmlPath;
    }
  }

  // Path traversal guard: must be under the docs dir with trailing separator
  const docsPathWithSlash = `${docsPath}/`;
  if (fullPath !== docsPath && !fullPath.startsWith(docsPathWithSlash,)) {
    return new Response("Documentation not found", { status: 404, },);
  }

  // A directory cannot be served as a file (readFileSync would throw EISDIR);
  // slash-less directory URLs get the same 404 as a missing document.
  if (existsSync(fullPath,) && statSync(fullPath,).isDirectory()) {
    return new Response("Documentation not found", { status: 404, },);
  }

  if (existsSync(fullPath,)) {
    const acceptEncoding = request.headers.get("accept-encoding",) ?? "";
    const ifNoneMatch = request.headers.get("if-none-match",);
    return respondWithFile(fullPath, acceptEncoding, ifNoneMatch,);
  }

  return new Response("Documentation not found", { status: 404, },);
}

/**
 * Build the non-API request handler: serves views, docs, and static files.
 * @param docs - docs configuration
 * @param docs.public - optional whitelist of allowed top-level doc sections
 * @returns async request handler returning a `Response` (200/302/304/404).
 */
export function createNonApiHandler(
  docs: { enabled?: boolean; public?: string[] },
): (request: Request,) => Promise<Response> {
  return async (request: Request,): Promise<Response> => {
    const url = new URL(request.url,);

    const docsResult = handleDocsRequest(url, request, docs,);
    if (docsResult) { return docsResult; }

    const fullPath = resolvePublicFilePath(publicDir(), url.pathname === "/" ? "index.html" : url.pathname,);
    if (!fullPath) { return new Response("Not found", { status: 404, },); }

    const ext = fullPath.split(".",).pop()?.toLowerCase();
    if (ext === "html" || ext === "htm") {
      if (url.pathname.startsWith("/views/",)) {
        return new Response(null, { status: 302, headers: { Location: "/views/", }, },);
      }

      if (!isValidHtml(fullPath,)) { return new Response("Not found", { status: 404, },); }
    }

    const acceptEncoding = request.headers.get("accept-encoding",) ?? "";
    const ifNoneMatch = request.headers.get("if-none-match",);
    return respondWithFile(fullPath, acceptEncoding, ifNoneMatch,);
  };
}

interface HashedDirIndex {
  mtimeMs: number;
  entries: Map<string, number>;
}

// A directory's mtime changes when an entry is added, removed, or renamed -
// exactly when the hashed sibling set changes (a rebuild writes a new hash).
// The index memoizes readdir + per-entry stat behind that one cheap stat.
const hashedDirIndexCache = new Map<string, HashedDirIndex>();

function statMtimeMs(path: string,): number | undefined {
  try {
    return statSync(path,).mtimeMs;
  } catch {
    return undefined;
  }
}

function readHashedDir(dir: string,): Map<string, number> | null {
  const entries = new Map<string, number>();
  try {
    for (const entry of readdirSync(dir,)) {
      const mtimeMs = statMtimeMs(`${dir}/${entry}`,);
      // best-effort: a file that vanished is not a candidate
      if (mtimeMs !== undefined) { entries.set(entry, mtimeMs,); }
    }
  } catch {
    return null;
  }

  return entries;
}

function hashedDirIndex(dir: string,): Map<string, number> | null {
  const mtimeMs = statMtimeMs(dir,);
  if (mtimeMs === undefined) {
    hashedDirIndexCache.delete(dir,);
    return null;
  }

  const cached = hashedDirIndexCache.get(dir,);
  if (cached?.mtimeMs === mtimeMs) { return cached.entries; }

  const entries = readHashedDir(dir,);
  if (entries === null) {
    hashedDirIndexCache.delete(dir,);
    return null;
  }

  hashedDirIndexCache.set(dir, { mtimeMs, entries, },);
  return entries;
}

/**
 * Resolve a bare build-output name (`/alpine-init.js`) to its content-hashed
 * sibling (`/alpine-init-abc12345.js`). `build:frontend` rewrites only static
 * HTML; view templates render from `src/views` and keep the bare names, so
 * this fallback is what keeps rendered pages from 404ing their bundles.
 * @param publicPath - absolute candidate path under the public dir
 * @returns the hashed sibling's absolute path, or `null` when none matches.
 */
function resolveHashedVariant(publicPath: string,): string | null {
  const slash = publicPath.lastIndexOf("/",);
  const dir = slash === -1 ? "." : publicPath.slice(0, slash,);
  const name = publicPath.slice(slash + 1,);
  const dot = name.lastIndexOf(".",);
  if (dot <= 0) { return null; }

  const entries = hashedDirIndex(dir,);
  if (entries === null) { return null; }

  const ext = name.slice(dot,);
  const stem = name.slice(0, dot,);
  // Repeated builds leave several hashed siblings. Choose the newest by mtime
  // so a bare name resolves to the current build; equal mtimes break by
  // filename so the result never depends on readdirSync order.
  let bestEntry: string | null = null;
  let bestMtime = -Infinity;
  for (const [entry, mtimeMs,] of entries) {
    if (
      entry !== name &&
      entry.startsWith(`${stem}-`,) &&
      entry.endsWith(ext,) &&
      HASHED_ASSET_PATTERN.test(entry,)
    ) {
      if (
        bestEntry === null ||
        mtimeMs > bestMtime ||
        (mtimeMs === bestMtime && entry < bestEntry)
      ) {
        bestEntry = entry;
        bestMtime = mtimeMs;
      }
    }
  }

  return bestEntry === null ? null : `${dir}/${bestEntry}`;
}

/**
 * Resolve a request pathname against a public directory: exact file, then
 * `.html` suffix, then the content-hashed sibling (see `resolveHashedVariant`).
 * @param publicDir - root directory to resolve within
 * @param pathname - request pathname; paths escaping `publicDir` resolve to `null`
 * @returns absolute file path, or `null` when nothing resolves.
 */
export function resolvePublicFilePath(publicDir: string, pathname: string,): string | null {
  // Never serve the asset-copy bookkeeping manifest written by init-asset-compression.ts;
  // narrow to the exact name so operator dot-paths like `.well-known/` keep working.
  if (basename(pathname,) === ASSET_COPY_MANIFEST_NAME) { return null; }
  const publicPath = normalize(join(publicDir, pathname,),);
  const dirWithSlash = `${publicDir}/`;
  if (publicPath !== publicDir && !publicPath.startsWith(dirWithSlash,)) { return null; }
  if (existsSync(publicPath,) && !statSync(publicPath,).isDirectory()) { return publicPath; }
  const htmlPath = `${publicPath}.html`;
  if (existsSync(htmlPath,) && !statSync(htmlPath,).isDirectory()) { return htmlPath; }

  return resolveHashedVariant(publicPath,);
}

/**
 * Check if a file starts with a valid HTML doctype/tag.
 * @param fullPath - absolute file path
 * @returns `true` when the first non-whitespace chunk of the file is `<!doctype` / `<!DOCTYPE` / `<html`.
 */
function isValidHtml(fullPath: string,): boolean {
  const head = readFileSync(fullPath, "utf8",).slice(0, 1024,).trimStart();
  return head.startsWith("<!doctype",) || head.startsWith("<!DOCTYPE",) || head.startsWith("<html",);
}
