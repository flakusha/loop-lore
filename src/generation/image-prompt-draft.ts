// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Assistant image-prompt drafting: map chat state to a {@link TemplateContext},
 * render the image prompt writer's LLM messages, and call the shared AUX
 * runner. The draft is RETURNED to the caller for admission; nothing reaches
 * an image provider from here.
 */
import type { Kysely, } from "kysely";
import { callAux, } from "../aux-pipeline/runner";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { loadMediaTemplateContext, } from "./prompt-templates/context";
import { buildImagePrompt, } from "./prompt-templates/messages";
import type { DetailLevel, SdGenMode, } from "./prompt-templates/types";

/** Gen mode used when the request does not pick one. */
const DEFAULT_IMAGE_DRAFT_MODE: SdGenMode = "last";
/** Detail level used when the request does not pick one. */
const DEFAULT_IMAGE_DRAFT_DETAIL: DetailLevel = "balanced";

/** Inputs for one assistant image-prompt draft. */
export interface ImagePromptDraftOptions {
  database: Kysely<DB>;
  config: Config;
  /** Chat whose state becomes the template context. */
  chatId: string;
  /** Requesting user (BYO key + telemetry plus their display name). */
  userId: string;
  mode?: SdGenMode;
  detail?: DetailLevel;
}

/** One admitted-for-review prompt draft. */
export interface ImagePromptDraft {
  prompt: string;
  mode: SdGenMode;
  detail: DetailLevel;
  profileId: string;
}

/**
 * Draft an image prompt from chat state through the shared AUX caller.
 * @param options - chat, user, config and optional mode/detail
 * @returns the draft, or null when the AUX model is unconfigured or failed
 */
export async function draftImagePrompt(options: ImagePromptDraftOptions,): Promise<ImagePromptDraft | null> {
  const mode = options.mode ?? DEFAULT_IMAGE_DRAFT_MODE;
  const detail = options.detail ?? DEFAULT_IMAGE_DRAFT_DETAIL;
  const context = await loadMediaTemplateContext(options.database, options.chatId, {
    userId: options.userId,
  },);

  const draft = buildImagePrompt(mode, detail, context,);

  let content: string | null = null;
  try {
    const result = await callAux("image-prompt", options.config, options.database, draft.messages, {
      userId: options.userId,
      chatId: options.chatId,
      // A media prompt rewrite is longer than a classifier label; the
      // profile's hint is the writer's own budget for the output.
      timeoutMs: 15_000,
      maxTokens: draft.profile.maxTokenHint,
      temperature: 0.7,
    },);

    content = result?.content?.trim() || null;
  } catch {
    content = null;
  }

  if (!content) { return null; }
  return { prompt: content, mode, detail, profileId: draft.resolvedProfileId, };
}
