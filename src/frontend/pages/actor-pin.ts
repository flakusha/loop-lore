// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 253

/**
 * Per-actor provider/model pin presentation helpers for the character
 * edit form. Mirrors the chat-pin helpers (`buildChatPin` /
 * `applyChatPin` in chat-settings/gm-config-presentation.ts) against
 * the `actors.settings` blob the autorouting reader consumes
 * (`readActorPin`: `provider` / `model` keys, `modelId` legacy alias).
 */
import { safeJsonParse, } from "../../utils";
export {
  actorPinTosBlocked,
  createActorPinTosGuard,
  isActorPinRestricted,
  isActorPinTosNoticeVisible,
} from "./actor-pin-tos-guard";
export type {
  ActorPinRestrictionFetcher,
  ActorPinServerVerdict,
  ActorPinTosGuard,
} from "./actor-pin-tos-guard";

/** Form field values for the actor-pin inputs ("" = no actor pin). */
export interface ActorPinFields {
  actorPinProvider: string;
  actorPinModel: string;
}

/**
 * Load the actor-pin form fields from a raw `actors.settings` value
 * (JSON string or parsed record). Non-string pin values read as blank.
 * @param settings - actors.settings JSON string, parsed record, or nullish
 * @returns the form fields, blank when no pin is stored
 */
export function actorPinFieldsFromSettings(
  settings: string | Record<string, unknown> | null | undefined,
): ActorPinFields {
  let record: Record<string, unknown> = {};
  if (typeof settings === "string") {
    const parsed = safeJsonParse<Record<string, unknown>>(settings,);
    if (parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value,)) {
      record = parsed.value;
    }
  } else if (settings && typeof settings === "object") {
    record = settings;
  }

  const provider = record.provider;
  const model = record.model ?? record.modelId;
  return {
    actorPinProvider: typeof provider === "string" ? provider : "",
    actorPinModel: typeof model === "string" ? model : "",
  };
}

/**
 * Actor-pin payload for the PUT /api/actors/:id update. Nulls clear the
 * pin back to the chat pin / Auto routing (the backend deletes the
 * actors.settings keys).
 * @param fields - pin fields off the edit form
 * @returns {provider: string | null, model: string | null}
 */
export function buildActorPin(
  fields: ActorPinFields,
): { provider: string | null; model: string | null } {
  return {
    provider: fields.actorPinProvider.trim() || null,
    model: fields.actorPinModel.trim() || null,
  };
}

/**
 * Write the actor pin into an actors.settings record in place: trimmed
 * provider/model when set, keys pruned when cleared. The legacy
 * `modelId` alias is pruned too, so the record alone yields the final
 * state regardless of backend merge order.
 * @param settings - settings record being built (mutated)
 * @param fields - pin fields off the edit form
 */
export function applyActorPin(
  settings: Record<string, unknown>,
  fields: ActorPinFields,
): void {
  const pinProvider = fields.actorPinProvider.trim();
  const pinModel = fields.actorPinModel.trim();
  if (pinProvider) { settings.provider = pinProvider; }
  else { delete settings.provider; }

  if (pinModel) { settings.model = pinModel; }
  else { delete settings.model; }

  delete settings.modelId;
}
