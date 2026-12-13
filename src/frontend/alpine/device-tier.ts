// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export type DeviceTier = "high" | "medium" | "low" | "none";

export interface DeviceTierSignals {
  webgl: boolean;
  deviceMemory?: number | null;
  reducedMotion: boolean;
  maxTextureSize?: number | null;
}

export function detectDeviceTier(signals: DeviceTierSignals,): DeviceTier {
  if (!signals.webgl) { return "none"; }
  if (signals.reducedMotion) { return "low"; }
  const mem = signals.deviceMemory ?? null;
  const tex = signals.maxTextureSize ?? null;
  if (mem !== null && mem > 0 && mem < 4) { return "low"; }
  if (tex !== null && tex > 0 && tex < 4096) { return "low"; }
  if (mem !== null && mem >= 8) { return "high"; }
  return "medium";
}

let cached: DeviceTier | null = null;

export function probeDeviceTier(): DeviceTier {
  if (cached) { return cached; }
  if (typeof window === "undefined" || typeof navigator === "undefined" || typeof document === "undefined") {
    cached = "none";
    return cached;
  }

  let webgl = false;
  let maxTextureSize: number | null = null;
  try {
    const canvas = document.createElement("canvas",);
    const gl = (canvas.getContext("webgl2",) || canvas.getContext("webgl",)) as WebGLRenderingContext | null;
    if (gl) {
      webgl = true;
      const v = gl.getParameter(gl.MAX_TEXTURE_SIZE,);
      if (typeof v === "number") { maxTextureSize = v; }
    }
  } catch {
    webgl = false;
  }

  const nav = navigator as Navigator & { deviceMemory?: number };
  const reducedMotion = typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)",).matches
    : false;

  const tier = detectDeviceTier({
    webgl,
    deviceMemory: nav.deviceMemory ?? null,
    reducedMotion,
    maxTextureSize,
  },);

  cached = tier;
  return tier;
}

export function getDeviceTier(): DeviceTier {
  return cached ?? probeDeviceTier();
}

export function resetDeviceTierCache(): void {
  cached = null;
}

export function shouldShowPoster(tier: DeviceTier = getDeviceTier(),): boolean {
  return tier === "none" || tier === "low";
}

export default { detectDeviceTier, probeDeviceTier, getDeviceTier, resetDeviceTierCache, shouldShowPoster, };
