// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeJsonParse, safeJsonStringify, } from "../../utils";

/** Per-actor provider/model pin payload (mirrors the chatPin shape). */
export interface ActorPinPayload {
  provider?: string | null;
  model?: string | null;
}

/**
 * Merge an actor pin into `actors.settings` without clobbering unrelated
 * keys. Trimmed non-empty strings set the `provider`/`model` keys the
 * autorouting reader (`readActorPin`) consumes; null/empty clears that
 * half (falls through to the chat pin, then Auto). A present `model`
 * also prunes the legacy `modelId` alias — mirroring the chat-pin write.
 * @param settings - existing raw settings JSON
 * @param pin - pin fields off the update body
 * @returns Serialized settings, or null when serialization fails
 */
export function settingsWithActorPin(
  settings: string | null,
  pin: ActorPinPayload,
): string | null {
  const parsed = safeJsonParse<Record<string, unknown>>(settings ?? "{}",);
  const base = parsed.ok && typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value,)
    ? { ...parsed.value, }
    : {};

  const applyPinValue = (key: "provider" | "model", value: string | null | undefined,): void => {
    if (value === undefined) { return; }
    const trimmed = value?.trim() ?? "";
    if (trimmed) { base[key] = trimmed; }
    else { delete base[key]; }
  };

  applyPinValue("provider", pin.provider,);
  applyPinValue("model", pin.model,);
  if (pin.model !== undefined) { delete base.modelId; }

  const result = safeJsonStringify(base,);
  return result.ok ? result.value : null;
}
