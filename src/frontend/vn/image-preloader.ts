// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 272

/** Preloads background images and character portraits for VN scenes. */

// ── Types ──────────────────────────────────────────────────

export interface PreloadResult {
  url: string;
  loaded: boolean;
  error?: string;
}

export interface PreloadStats {
  total: number;
  loaded: number;
  failed: number;
  cached: number;
}

// ── Image Cache ────────────────────────────────────────────

const imageCache = new Map<string, HTMLImageElement>();
interface InFlightPreload {
  promise: Promise<PreloadResult>;
  cancel: () => void;
}
const inFlight = new Map<string, InFlightPreload>();
const MAX_CACHE_SIZE = 50;
/** Hung loads fail after this; callers may pass a shorter/longer per-request timeout. */
const LOAD_TIMEOUT_MS = 10_000;

// ── Core Preload Function ──────────────────────────────────

export function preloadImage(
  url: string,
  timeoutMs = LOAD_TIMEOUT_MS,
): Promise<PreloadResult> {
  // Check cache first
  if (imageCache.has(url,)) {
    return Promise.resolve({ url, loaded: true, },);
  }

  const existing = inFlight.get(url,);
  if (existing) { return existing.promise; }

  const { promise, resolve, } = Promise.withResolvers<PreloadResult>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const finish = (result: PreloadResult, cacheImage?: HTMLImageElement,): void => {
    if (settled) { return; }
    settled = true;
    clearTimeout(timer,);
    inFlight.delete(url,);
    if (cacheImage) {
      imageCache.set(url, cacheImage,);
      manageCacheSize();
    }

    resolve(result,);
  };

  inFlight.set(url, {
    promise,
    cancel: () => finish({ url, loaded: false, error: `Failed to load: ${url}`, },),
  },);

  try {
    const img = new Image();
    img.addEventListener("load", () => finish({ url, loaded: true, }, img,),);
    img.addEventListener("error", () => finish({ url, loaded: false, error: `Failed to load: ${url}`, },),);
    timer = setTimeout(() => finish({ url, loaded: false, error: `Timed out loading: ${url}`, },), timeoutMs,);
    img.src = url;
  } catch {
    finish({ url, loaded: false, error: `Failed to load: ${url}`, },);
  }

  return promise;
}

// ── Batch Preloading ───────────────────────────────────────

export async function preloadImages(urls: string[],): Promise<PreloadResult[]> {
  const settled = await Promise.allSettled(
    Array.from(urls, (url,) => preloadImage(url,),),
  );

  const out: PreloadResult[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled") { out.push(r.value,); }
  }

  return out;
}

// ── Scene Preloading ───────────────────────────────────────

export interface SceneImages {
  backgroundUrl?: string;
  portraitUrl?: string;
  /** Resolved cast sprite URLs (emotion variants) so swaps never flash. */
  spriteUrls?: string[];
}

/**
 * Collect background + portrait + cast-sprite URLs from current and next N scenes.
 * @param scenes
 * @param currentIndex
 * @param preloadCount
 */
function collectSceneUrls(scenes: SceneImages[], currentIndex: number, preloadCount: number,): string[] {
  const urls: string[] = [];
  const indices = [currentIndex,];
  for (let i = 1; i <= preloadCount; i++) {
    if (currentIndex + i < scenes.length) { indices.push(currentIndex + i,); }
  }

  for (const idx of indices) {
    const scene = scenes[idx];
    if (scene?.backgroundUrl) { urls.push(scene.backgroundUrl,); }
    if (scene?.portraitUrl) { urls.push(scene.portraitUrl,); }
    for (const url of scene?.spriteUrls ?? []) { urls.push(url,); }
  }

  return [...new Set(urls,),];
}

export async function preloadSceneImages(
  scenes: SceneImages[],
  currentIndex: number,
  preloadCount = 2,
): Promise<PreloadStats> {
  const uniqueUrls = collectSceneUrls(scenes, currentIndex, preloadCount,);

  const urlsToFetch: string[] = [];
  for (const url of uniqueUrls) {
    if (!imageCache.has(url,)) { urlsToFetch.push(url,); }
  }

  if (urlsToFetch.length === 0) {
    return { total: uniqueUrls.length, loaded: 0, failed: 0, cached: uniqueUrls.length, };
  }

  const results = await preloadImages(urlsToFetch,);
  let loadedCount = 0;
  let failedCount = 0;
  for (const r of results) {
    if (r.loaded) { loadedCount++; }
    else { failedCount++; }
  }

  return {
    total: uniqueUrls.length,
    loaded: loadedCount,
    failed: failedCount,
    cached: uniqueUrls.length - urlsToFetch.length,
  };
}

// ── Cache Management ───────────────────────────────────────

function manageCacheSize(): void {
  if (imageCache.size <= MAX_CACHE_SIZE) {
    return;
  }

  // Remove oldest entries (first N entries)
  const entriesToRemove = imageCache.size - MAX_CACHE_SIZE;
  const keys = [...imageCache.keys(),];
  for (let i = 0; i < entriesToRemove; i++) {
    const key = keys[i];
    if (key) { imageCache.delete(key,); }
  }
}

export function clearCache(): void {
  imageCache.clear();
  for (const entry of [...inFlight.values(),]) { entry.cancel(); }
  inFlight.clear();
}

export function getCacheSize(): number {
  return imageCache.size;
}

// ── Utility Functions ──────────────────────────────────────

export function isImageCached(url: string,): boolean {
  return imageCache.has(url,);
}

export function getCachedImage(url: string,): HTMLImageElement | undefined {
  return imageCache.get(url,);
}

// ── Fallback Handling ──────────────────────────────────────

export function getImageWithFallback(
  url: string | undefined,
  fallback = "/images/vn-placeholder.png",
): string {
  if (!url) { return fallback; }
  return url;
}

// ── Loading Indicator ──────────────────────────────────────

export interface LoadingIndicator {
  show: () => void;
  hide: () => void;
  updateProgress: (loaded: number, total: number,) => void;
}

export function createLoadingIndicator(
  container: HTMLElement,
): LoadingIndicator {
  const indicator = document.createElement("div",);
  indicator.className = "vn-loading-indicator";
  indicator.style.display = "none";

  const text = document.createElement("span",);
  text.className = "vn-loading-text";
  text.textContent = "Loading images...";
  indicator.append(text,);

  const progress = document.createElement("div",);
  progress.className = "vn-loading-progress";
  indicator.append(progress,);

  container.append(indicator,);

  return {
    show: () => {
      indicator.style.display = "flex";
    },
    hide: () => {
      indicator.style.display = "none";
    },
    updateProgress: (loaded: number, total: number,) => {
      const percent = total > 0 ? Math.round((loaded / total) * 100,) : 0;
      text.textContent = `Loading images... ${loaded}/${total}`;
      progress.style.setProperty("--progress", String(percent / 100,),);
    },
  };
}
