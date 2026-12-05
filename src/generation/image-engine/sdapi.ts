// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { ImageProviderConfig, } from "../../config/schema";
import { safeFetch, safeJsonStringify, } from "../../utils";
import { decodeImages, failure, } from "./helpers";
import type { ImageGenOptions, ImageGenOutcome, } from "./types";

/**
 * Generate images via the Stable Diffusion WebUI (SDAPI) txt2img endpoint.
 * @param sdConfig
 * @param opts
 * @returns {Promise<ImageGenOutcome>}
 */
export async function generateSDAPI(
  sdConfig: ImageProviderConfig,
  opts: ImageGenOptions,
): Promise<ImageGenOutcome> {
  const n = opts.n;
  const url = `${sdConfig.baseUrl.replace(/\/+$/, "",)}/sdapi/v1/txt2img`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...((opts.apiKey ?? sdConfig.apiKey) && { Authorization: `Bearer ${opts.apiKey ?? sdConfig.apiKey}`, }),
  };

  const sdPayload = safeJsonStringify({
    prompt: opts.prompt,
    negative_prompt: opts.negativePrompt ?? sdConfig.defaults.negativePrompt ?? "",
    width: opts.width ?? sdConfig.defaults.width,
    height: opts.height ?? sdConfig.defaults.height,
    steps: opts.steps ?? sdConfig.defaults.steps,
    cfg_scale: opts.cfgScale ?? sdConfig.defaults.cfgScale,
    sampler_name: opts.samplerName ?? sdConfig.defaults.sampler,
    batch_size: n,
  },);

  // Base64 image payloads can exceed safeFetch's default size cap.
  const result = await safeFetch<unknown>(url, {
    method: "POST",
    headers,
    body: sdPayload.ok ? sdPayload.value : "{}",
    timeout: sdConfig.generationTimeout ?? 120_000,
    maxSize: Number.MAX_SAFE_INTEGER,
    handle401: false,
  },);

  if (!result.ok) {
    return failure(`Image generation failed: ${result.error.message}`, 502,);
  }

  const payload: unknown = result.data;
  const images = typeof payload === "object" && payload !== null && !Array.isArray(payload,) && "images" in payload
    ? payload.images
    : undefined;

  if (!Array.isArray(images,) || !images.every((img,): img is string => typeof img === "string")) {
    return failure("Image generation failed: expected images array of strings", 502,);
  }

  return decodeImages(images, "image/png",);
}
