// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Client-side face-anchor detection with a browser fallback.
 *
 * The server vision model is tried first. When the endpoint reports
 * `503 {unavailable: true}` (no model/integration configured), the only
 * offline fallback is the native Shape Detection `FaceDetector` API:
 * zero bundle bytes and zero model weights, Chromium-only, and often absent
 * even there (it needs a platform backend). No WASM model is bundled because
 * the repo ships none and weights cannot be fetched offline.
 */
import { type AnchorDetection, normalizePoint, } from "./asset-anchor";

/** Minimal subset of the Shape Detection FaceDetector API we use. */
export interface FaceDetectorLike {
  detect(
    source: CanvasImageSource,
  ): Promise<readonly { boundingBox: { x: number; y: number; width: number; height: number } }[]>;
}

/** Server endpoint outcome, discriminated by HTTP status. */
export type ServerFaceResult =
  | { status: "ok"; point: { x: number; y: number } }
  | { status: "no-face" }
  | { status: "unavailable" }
  | { status: "failed" };

/**
 * Classify the face-anchor endpoint response.
 * @param status - HTTP status.
 * @param body - Parsed JSON body (may be null).
 * @returns ok (clamped 0..1), no-face (422), unavailable (503), or failed.
 */
export function serverFaceResult(status: number, body: unknown,): ServerFaceResult {
  if (status === 503) { return { status: "unavailable", }; }
  if (status === 422) { return { status: "no-face", }; }
  if (status !== 200) { return { status: "failed", }; }
  const { x, y, } = (body ?? {}) as { x?: unknown; y?: unknown };
  if (typeof x !== "number" || typeof y !== "number") { return { status: "failed", }; }
  if (!Number.isFinite(x,) || !Number.isFinite(y,)) { return { status: "failed", }; }
  return { status: "ok", point: normalizePoint(1, 1, x, y,), };
}

/**
 * Native Shape Detection detector when this browser exposes one.
 * @returns A detector, or null when unsupported (most browsers, incl. Linux).
 */
export function getBrowserFaceDetector(): FaceDetectorLike | null {
  const ctor = (globalThis as {
    FaceDetector?: new(opts?: { maxDetectedFaces?: number },) => FaceDetectorLike;
  }).FaceDetector;

  if (typeof ctor !== "function") { return null; }
  try {
    return new ctor({ maxDetectedFaces: 1, },);
  } catch {
    return null;
  }
}

/** Inputs for {@link detectFaceAnchor}. */
export interface DetectFaceAnchorOpts {
  assetId: string;
  image: CanvasImageSource;
  /** Source pixel dimensions (used to normalize the face box). */
  width: number;
  height: number;
  server: (assetId: string,) => Promise<ServerFaceResult>;
  browser: FaceDetectorLike | null;
}

/**
 * Try the server suggestion, then the browser detector on 503/unavailable.
 * @param opts - Server transport, browser detector, image and dimensions.
 * @returns The suggested anchor and its source, or null when neither found a face.
 */
export async function detectFaceAnchor(opts: DetectFaceAnchorOpts,): Promise<AnchorDetection | null> {
  const server = await opts.server(opts.assetId,);
  if (server.status === "ok") { return { point: server.point, source: "server", }; }
  if (server.status !== "unavailable" || !opts.browser) { return null; }

  try {
    const faces = await opts.browser.detect(opts.image,);
    const box = faces[0]?.boundingBox;
    if (!box) { return null; }
    return {
      point: normalizePoint(opts.width, opts.height, box.x + box.width / 2, box.y + box.height / 2,),
      source: "browser",
    };
  } catch {
    return null;
  }
}
