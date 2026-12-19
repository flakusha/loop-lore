// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Face-anchor suggestion: asks the configured vision model to estimate the
 * face center of an asset so the anchor editor can prefill its marker.
 *
 * Manual placement always wins. The suggestion is never persisted: render
 * paths read explicit transform rows only, so caching a guess in the `default`
 * row would either leak into rendering or be invisible anyway.
 */
import type { Kysely, } from "kysely";
import { resolveModelCapabilities, } from "../admin/model-capabilities";
import type { AssetRecord, } from "../assets/service";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { clamp, safeJsonParse, } from "../utils";
import { readCaptionImages, resolveVisionRole, } from "./caption-route";
import type { GenerationMessage, } from "./gen-types-options";
import { getProvider, resolveProvider, } from "./providers/registry";

/** Clamped face-center suggestion in 0..1 image space. */
export interface FaceAnchorSuggestion {
  x: number;
  y: number;
  source: string;
}

/** Outcome of a suggestion request. */
export type FaceAnchorResult =
  | { status: "ok"; suggestion: FaceAnchorSuggestion }
  | { status: "no-face" }
  | { status: "unavailable"; reason: string };

const FACE_ANCHOR_PROMPT = "You locate faces in images. Reply with ONLY a JSON object " +
  '{"x": <number 0..1>, "y": <number 0..1>} giving the center of the most prominent face, ' +
  "where (0,0) is the top-left corner and (1,1) the bottom-right. " +
  'If no face is visible reply {"x": null, "y": null}.';

/**
 * Parse a model reply into a clamped anchor.
 * @param content - Raw model text (JSON may be wrapped in prose/fences).
 * @returns The clamped suggestion, or null when absent or non-numeric.
 */
export function parseFaceAnchorReply(content: string,): FaceAnchorSuggestion | null {
  const match = content.match(/\{[^}]*\}/u,);
  if (!match) { return null; }
  const parsed = safeJsonParse<{ x?: unknown; y?: unknown }>(match[0],);
  if (!parsed.ok) { return null; }

  const { x, y, } = parsed.value ?? {};
  if (typeof x !== "number" || typeof y !== "number") { return null; }
  if (!Number.isFinite(x,) || !Number.isFinite(y,)) { return null; }
  return { x: clamp(x, 0, 1,), y: clamp(y, 0, 1,), source: "vision-model", };
}

/**
 * Ask the configured vision model for a face center.
 * @param opts - Database, config, and the (owner-checked) asset.
 * @returns Suggestion, no-face, or a reason detection is unavailable.
 */
export async function detectFaceAnchor({
  database,
  config,
  asset,
}: {
  database: Kysely<DB>;
  config: Config;
  asset: AssetRecord;
},): Promise<FaceAnchorResult> {
  const log = getLogger().child({ module: "generation/face-anchor", },);
  const role = await resolveVisionRole(config, database,);
  if (!role.provider || !role.model) {
    return { status: "unavailable", reason: "No captioning/vision model configured", };
  }

  const provider = getProvider(role.provider,);
  if (!provider) {
    return { status: "unavailable", reason: "Vision provider unavailable", };
  }

  const caps = await resolveModelCapabilities(database, role.provider, role.model,);
  if (caps && !caps.supportsVision) {
    return { status: "unavailable", reason: "Configured model has no vision capability", };
  }

  const images = await readCaptionImages({
    db: database,
    asset,
    uploadDir: config.assets.uploadDir,
    log,
  },);

  if (!images) {
    return { status: "unavailable", reason: "Asset image bytes unavailable", };
  }

  let apiKey: string | undefined;
  try {
    const resolved = await resolveProvider({
      provider: role.provider,
      model: role.model,
      userId: asset.owner_id,
      config,
      db: database,
    },);

    apiKey = resolved.resolvedApiKey;
  } catch (error) {
    log.debug("BYO key resolution failed; falling back to provider key", { error, },);
  }

  const userMessage: GenerationMessage = { role: "user", content: "Locate the face in this image.", images, };
  try {
    const result = await provider.complete({
      model: role.model,
      messages: [{ role: "system", content: FACE_ANCHOR_PROMPT, }, userMessage,],
      params: { maxTokens: 64, temperature: 0, },
      apiKey,
    },);

    const suggestion = parseFaceAnchorReply(result.content,);
    return suggestion ? { status: "ok", suggestion, } : { status: "no-face", };
  } catch (error) {
    log.warn("face-anchor suggestion failed", { assetId: asset.id, error, },);
    return { status: "unavailable", reason: "Vision model call failed", };
  }
}
