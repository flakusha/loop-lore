// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Policy section — injects a content-rating policy as a system message
 * so the model writes within the chat's effective content-rating limit (the
 * resolved limit is stated inside the injected text).
 *
 * Rating-aware: when NSFW is disallowed (`allowNsfw` false, or the runtime
 * admin toggle in `nsfwRuntimeConfig`), the SFW-only variant
 * (`nsfwPolicySfw`) is injected instead of the full taxonomy — the model gets
 * an explicit restriction rather than levels it must not use. Both texts are
 * config-driven via `resolveSystemPrompt` over `configs/templates/llm.yaml`.
 */
import { getRuntimeNsfwConfig, } from "../../../nsfw/runtime-config";
import { resolveSystemPrompt, } from "../../../prompts";
import { wrapSection, } from "../../xml-utils";
import type { SectionBuilder, } from "../types";

/**
 * Limit facts appended to the NSFW policy.
 *
 * The chat row has no rating column (only an NSFW on/off override), so the
 * chat imposes no rating ceiling of its own; the effective limit is the
 * weakest link of the character's content rating and the user's saved
 * maximum rating, enforced on generated output by the post-generation hook
 * (`computeEffectiveLimit` / `isAllowed` in `generation/hooks/nsfw-rating.ts`).
 * Those inputs are not available at prompt-assembly time, so state what is
 * resolved here instead of a vague "chat's maximum allowed rating".
 */
const RESOLVED_LIMIT_NOTE = [
  "Resolved limit for this chat:",
  "- The chat itself sets no rating ceiling (it only toggles NSFW on or off).",
  "- Your effective limit is the lowest of the character's content rating and the user's saved maximum rating; it is enforced on your output after generation.",
  "- If you cannot tell which level applies, stay at the lower one.",
].join("\n",);

export const nsfwPolicySection: SectionBuilder = {
  name: "nsfwPolicy",
  enabled: (ctx,) => ctx.config?.nsfw.allowNsfw ?? true,
  build: (ctx,) => {
    const nsfwAllowed = (ctx.config?.nsfw.allowNsfw ?? true) &&
      getRuntimeNsfwConfig().allowNsfw;

    const policy = resolveSystemPrompt(
      ctx.config?.templates.llm,
      nsfwAllowed ? "nsfwPolicy" : "nsfwPolicySfw",
    );

    if (!policy) { return []; }
    const content = nsfwAllowed ? `${policy}\n\n${RESOLVED_LIMIT_NOTE}` : policy;
    return [{ role: "system", content: wrapSection("nsfw_policy", content,), },];
  },
};
