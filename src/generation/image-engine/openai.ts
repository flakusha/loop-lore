// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { ImageProviderConfig, } from "../../config/schema";
import { getChildLogger, type Logger, } from "../../logger";
import { safeFetch, safeJsonStringify, } from "../../utils";
import { decodeImages, failure, } from "./helpers";
import type { ImageGenOptions, ImageGenOutcome, } from "./types";

/** The output containers the OpenAI-compatible images API accepts. */
const OPENAI_OUTPUT_FORMATS: ReadonlySet<string> = new Set(["png", "jpeg", "webp",],);

/** The MIME type of every accepted output container. */
const OPENAI_OUTPUT_MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/**
 * The module logger (null before logger init). The child is memoized per
 * module name, so every call writes into one stable child instead of a fresh
 * logger per statement. It shares the root's queue and transports, so its
 * records reach the root's file (JSONL) and DB transports.
 * @returns the child logger, or null when no root logger exists yet
 */
function log(): Logger | null {
  return getChildLogger("image-engine/openai",);
}

/**
 * The output container the OpenAI-compatible API accepts: `png`, `jpeg` or
 * `webp`. `jpg` is the vendor spelling of `jpeg`; anything else falls back to
 * `png` (the API default) and is logged.
 * @param outputFormat - the requested container
 * @returns a container the API accepts
 */
function openAIOutputFormat(outputFormat: string,): string {
  const trimmed = outputFormat.trim().toLowerCase();
  const mapped = trimmed === "jpg" ? "jpeg" : trimmed;
  if (OPENAI_OUTPUT_FORMATS.has(mapped,)) { return mapped; }

  log()?.warn("openai output format is not supported — png is used instead", {
    output_format: outputFormat,
  },);

  return "png";
}

/**
 * One edge of the requested size.
 * @param edge - the requested edge length
 * @returns the edge, or undefined when it is not a positive integer
 */
function positiveEdge(edge: number | undefined,): number | undefined {
  if (edge === undefined || !Number.isFinite(edge,)) { return undefined; }
  const rounded = Math.round(edge,);
  return rounded > 0 ? rounded : undefined;
}

/**
 * The image size the API is asked for: the explicit dimensions win, then the
 * openai-shaped `size`, then the provider default. The numeric dimensions come
 * first because the request route prefers them over `size`.
 * @param opts - the generation options
 * @param sdConfig - the provider configuration
 * @returns the wire size
 */
function openAISize(opts: ImageGenOptions, sdConfig: ImageProviderConfig,): string {
  const width = positiveEdge(opts.width,);
  const height = positiveEdge(opts.height,);
  if (width !== undefined || height !== undefined) {
    return `${width ?? sdConfig.defaults.width}x${height ?? sdConfig.defaults.height}`;
  }

  return opts.size ?? `${sdConfig.defaults.width}x${sdConfig.defaults.height}`;
}

/**
 * Generate images via the OpenAI-compatible images endpoint.
 * @param sdConfig
 * @param opts
 * @returns {Promise<ImageGenOutcome>}
 */
export async function generateOpenAI(
  sdConfig: ImageProviderConfig,
  opts: ImageGenOptions,
): Promise<ImageGenOutcome> {
  const outputFormat = openAIOutputFormat(opts.outputFormat ?? "png",);
  const n = opts.n;
  const size = openAISize(opts, sdConfig,);
  const url = `${sdConfig.baseUrl.replace(/\/+$/, "",)}/v1/images/generations`;
  const apiKey = opts.apiKey ??
    (sdConfig.apiKeyEnv ? process.env[sdConfig.apiKeyEnv] : undefined) ??
    sdConfig.apiKey;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(apiKey && { Authorization: `Bearer ${apiKey}`, }),
  };

  const payload = safeJsonStringify({
    ...(sdConfig.model && { model: sdConfig.model, }),
    prompt: opts.prompt,
    n,
    size,
    response_format: "b64_json",
    output_format: outputFormat,
    ...(opts.negativePrompt && { negative_prompt: opts.negativePrompt, }),
  },);

  // Base64 image payloads can exceed safeFetch's default size cap.
  const result = await safeFetch<unknown>(url, {
    method: "POST",
    headers,
    body: payload.ok ? payload.value : "{}",
    timeout: sdConfig.generationTimeout ?? 60_000,
    maxSize: Number.MAX_SAFE_INTEGER,
    handle401: false,
  },);

  if (!result.ok) {
    return failure(`Image generation failed: ${result.error.message}`, 502,);
  }

  const raw: unknown = result.data;
  const data = typeof raw === "object" && raw !== null && !Array.isArray(raw,) && "data" in raw
    ? raw.data
    : undefined;

  if (
    !Array.isArray(data,) ||
    !data.every((item,): item is { b64_json: string } =>
      typeof item === "object" && item !== null && !Array.isArray(item,) &&
      "b64_json" in item && typeof item.b64_json === "string"
    )
  ) {
    return failure("Image generation failed: expected data array of b64_json objects", 502,);
  }

  return decodeImages(data.map((item,) => item.b64_json), OPENAI_OUTPUT_MIME[outputFormat] ?? "image/png",);
}
