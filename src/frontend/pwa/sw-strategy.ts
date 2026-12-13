// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Service-worker route classification (1.0.0 THEME 4, TASK-pwa-cached-shell
 * slice 1). Pure module — no ServiceWorker APIs — so bun test covers the
 * strategy table without a browser.
 *
 * Security posture: the SW never caches authenticated responses. `/api/*` is
 * network-only (not even intercepted) and `/views/*` HTML is fetched
 * network-first and never written to Cache Storage; the only cache fallback
 * for a dead network is the public static `/offline.html` page. Cache-first
 * applies exclusively to the public static shell allowlist (CSS, JS bundles,
 * icons, fonts, manifest, offline page, plus runtime-cached public asset
 * prefixes).
 */

/**
 * Derive the cache version from precached content: FNV-1a over the inputs,
 * rendered as `v<8 hex>`. Stable for identical input; any content change
 * yields a different version, so activate purges the old cache.
 * @param contents - precache URLs and their file contents, in order
 * @returns derived cache version, e.g. `v1a2b3c4d`
 */
export function deriveSwCacheVersion(contents: readonly string[],): string {
  let hash = 0x811c9dc5;
  for (const content of contents) {
    for (let i = 0; i < content.length; i += 1) {
      hash ^= content.charCodeAt(i,);
      hash = Math.imul(hash, 0x01000193,);
    }

    // Separator: ["ab", "c"] and ["a", "bc"] must not hash identically.
    hash ^= 0xff;
    hash = Math.imul(hash, 0x01000193,);
  }

  return `v${(hash >>> 0).toString(16,).padStart(8, "0",)}`;
}

/**
 * Cache name version. Placeholder in source; scripts/build-frontend.mjs
 * replaces it in the emitted sw.js with deriveSwCacheVersion over the
 * PRECACHE_URLS file contents, so the version changes exactly when the
 * precached shell changes — never bump by hand.
 */
export const SW_CACHE_VERSION = "v00000000";

/** All SW-owned caches carry this prefix; activate purges other versions. */
export const CACHE_NAME_PREFIX = "loop-lore-shell";

/** @returns the Cache Storage name for the current shell version. */
export function cacheName(): string {
  return `${CACHE_NAME_PREFIX}-${SW_CACHE_VERSION}`;
}

/**
 * Max milliseconds the SW waits for a `/views` HTML response before falling
 * back. 10s (raised from 5s): view HTML is server-rendered and can exceed 5s
 * under load on a cold instance, where the shorter window turned a slow
 * server into a false "offline" page. Single source of truth — no other
 * bundle or config mirrors this value.
 */
export const VIEW_NETWORK_TIMEOUT_MS = 10_000;

/** Why a view load fell back: the server was slow, or the network is gone. */
export type ViewFailureKind = "slow-server" | "offline";

/**
 * Classify a failed view fetch. Our own timeout abort means the network was
 * up but the server answered too slowly (retryable); any other rejection —
 * fetch refused, DNS failure, device offline — is a genuine network failure.
 * @param timedOut - `true` when the {@link VIEW_NETWORK_TIMEOUT_MS} timer fired
 * @returns the failure kind driving the fallback response
 */
export function viewFailureKind(timedOut: boolean,): ViewFailureKind {
  return timedOut ? "slow-server" : "offline";
}

/**
 * Retryable "server too slow" fallback for a top-level view navigation —
 * deliberately NOT the offline page: the network works, the server was just
 * slow. Carries a Retry link back to the requested view.
 * @param url - the view URL the user asked for
 * @returns a 504 HTML response with a retry action
 */
export function slowServerResponse(url: string,): Response {
  const href = url.replaceAll('"', "&quot;",).replaceAll("<", "&lt;",).replaceAll(">", "&gt;",);
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Server too slow</title></head><body><main><h1>The server is taking too long</h1><p>The network is fine — the page just did not load in time. <a href="${href}">Retry</a></p></main></body></html>`;

  return new Response(html, {
    status: 504,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": "5",
      "Cache-Control": "no-store",
    },
  },);
}

/**
 * Public static shell precached at install. Bare bundle names (`/alpine-init.js`)
 * are served under the requested URL by the server's hashed-variant fallback,
 * so caching the bare URL caches the current build's content. Never list
 * `/api/*`, `/views/*`, or any authenticated surface here.
 */
export const PRECACHE_URLS: readonly string[] = [
  // Layout CSS (order mirrors src/views/layout.html)
  "/css/theme.css",
  "/css/theme-base.css",
  "/css/theme-default.css",
  "/css/app.css",
  "/css/gallery.css",
  "/css/vn.css",
  "/css/story.css",
  "/css/components/info-bubble.css",
  "/css/components/terminal-panel.css",
  "/css/components/audio-player.css",
  "/css/xterm.css",
  "/css/mobile-keynav.css",
  "/css/responsive.css",
  // Core JS bundles are fetched under their hashed names by the layout; they
  // are cached on first fetch by isShellAssetPath, not under bare aliases.
  // Brand + PWA surface
  "/favicon.svg",
  "/manifest.webmanifest",
  "/offline.html",
];

/** URL prefixes whose public static assets may be runtime-cached on first fetch. */
export const RUNTIME_CACHE_PREFIXES: readonly string[] = ["/css/", "/img/", "/locales/", "/components/",];

/** File extensions eligible for cache-first shell treatment. */
const SHELL_EXTENSIONS = new Set(["css", "js", "svg", "png", "jpg", "jpeg", "webp", "ico", "woff", "woff2", "json",],);

/** Root-level bundle stems whose hashed siblings are part of the shell. */
const SHELL_BUNDLE_STEMS = new Set(["alpine-init", "chat-vendor", "pages", "locale-init",],);

/** Bare bundle names served from dist/public that are part of the shell. */
const SHELL_BARE_NAMES = new Set([
  "/alpine-init.js",
  "/chat-vendor.js",
  "/pages.js",
  "/locale-init.js",
  "/manifest.webmanifest",
  "/offline.html",
  "/favicon.svg",
],);

/**
 * @param pathname - request pathname (leading slash)
 * @returns `true` for a root-level shell bundle, hashed or bare.
 */
function isRootShellBundle(pathname: string,): boolean {
  if (pathname.lastIndexOf("/",) !== 0) { return false; }
  const name = pathname.slice(1,);
  const extensionLength = name.endsWith(".js",) ? 3 : name.endsWith(".css",) ? 4 : 0;
  if (extensionLength === 0) { return false; }
  const stemWithHash = name.slice(0, -extensionLength,);
  const hashAt = stemWithHash.lastIndexOf("-",);
  const stem = hashAt > 0 ? stemWithHash.slice(0, hashAt,) : stemWithHash;
  return SHELL_BUNDLE_STEMS.has(stem,);
}

/**
 * @param pathname - request pathname (leading slash)
 * @returns `true` when the path is public static shell surface eligible for caching.
 */
export function isShellAssetPath(pathname: string,): boolean {
  if (SHELL_BARE_NAMES.has(pathname,) || isRootShellBundle(pathname,)) { return true; }
  if (!RUNTIME_CACHE_PREFIXES.some((p,) => pathname.startsWith(p,))) { return false; }
  const extension = pathname.split(".",).pop()?.toLowerCase() ?? "";
  return SHELL_EXTENSIONS.has(extension,);
}

/**
 * @param mode - Fetch request mode.
 * @returns `true` only for top-level navigations; htmx fragments must get a plain 503.
 */
export function shouldServeOfflinePage(mode: string,): boolean {
  return mode === "navigate";
}

/** Request classes the fetch handler distinguishes. */
export type RequestClass = "shell" | "view" | "api" | "passthrough";

/** Cache strategies the fetch handler implements. */
export type FetchStrategy = "cache-first" | "network-first-offline-page" | "network-only";

/**
 * Classify a fetch event's request. Non-GET, cross-origin, `/sw.js` itself and
 * anything outside the shell/view/api surfaces pass through untouched — the
 * browser's default network behavior applies and nothing is cached.
 * @param url - parsed request URL
 * @param method - HTTP method
 * @param mode - request mode (`"navigate"` for top-level document loads)
 * @param ownOrigin - the SW's origin (`self.location.origin`); empty in tests,
 *   which skips the cross-origin gate
 * @returns the request class
 */
export function classifyRequest(url: URL, method: string, mode: string, ownOrigin = "",): RequestClass {
  if (method.toUpperCase() !== "GET") { return "passthrough"; }
  if (ownOrigin !== "" && url.origin !== ownOrigin) { return "passthrough"; }
  if (url.pathname === "/sw.js") { return "passthrough"; }
  if (url.pathname === "/api" || url.pathname.startsWith("/api/",)) { return "api"; }
  if (url.pathname === "/views" || url.pathname.startsWith("/views/",)) { return "view"; }
  if (mode === "navigate") { return "view"; }
  if (isShellAssetPath(url.pathname,)) { return "shell"; }
  return "passthrough";
}

/**
 * Strategy per request class. `network-only` means the fetch handler must NOT
 * call `respondWith` at all (default network semantics, zero caching).
 */
const STRATEGY_BY_CLASS: Record<RequestClass, FetchStrategy> = {
  shell: "cache-first",
  view: "network-first-offline-page",
  api: "network-only",
  passthrough: "network-only",
};

/**
 * Strategy for a classified request.
 * @param requestClass - class from {@link classifyRequest}
 * @returns the fetch strategy
 */
export function strategyFor(requestClass: RequestClass,): FetchStrategy {
  return STRATEGY_BY_CLASS[requestClass];
}
