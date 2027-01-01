// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Loader for the `/dynamic/characters/:id/edit-form` partial. Runs the same
 * ownership-gated data assembly the htmx serve path performs —
 * `checkActorOwnership`, the actor row, arc, growth log, rig manifest link,
 * voice binding and actor pin — and projects it into a plain JSON-able
 * view-model, so a JSON `Accept` gets the character fields while the markup
 * path renders the identical form from the same object.
 *
 * The view-model carries raw fields only: the pre-rendered `avatarHtml` /
 * `avatarRemoveBtn` strings are derived by the HTML renderer from
 * `avatarId`, and the JSON branch omits them entirely.
 *
 * Denials are not data: a foreign or missing character returns the exact
 * HTML empty-state the serve path returns (HTML hides existence, so the JSON
 * branch answers the same `message` with a 404 instead of leaking fields).
 */

import type { Kysely, } from "kysely";
import { parseAlternateGreetings, } from "../../../characters/greetings";
import type { DB, } from "../../../db/schema";
import { parseChatPin, } from "../../../generation/routing/pool";
import { checkActorOwnership, } from "../../actor-auth";
import { readVoiceBinding, } from "../../characters/voice";
import { type ViewsViewer, } from "../access";
import { htmlResponse, } from "../layout";

/** One applied growth-log entry as the form's journal section binds it. */
export interface CharacterEditRecentEntry {
  axis: string;
  reason: string;
  recorded_at: string;
}

/**
 * The character fields the edit form binds, raw (escaping is the renderer's
 * job). Deliberately excludes the pre-rendered HTML strings the form embeds
 * (`avatarHtml`, `avatarRemoveBtn`): the HTML renderer derives them from
 * `avatarId`, and the JSON branch serves the raw fields alone.
 */
export interface CharacterEditFormViewModel {
  characterId: string;
  name: string;
  desc: string;
  systemPrompt: string;
  personality: string;
  appearance: string;
  defaultOutfit: string;
  welcome: string;
  alternateGreetings: string[];
  scenario: string;
  mesExample: string;
  postHistory: string;
  /** Raw avatar asset id, `""` when the actor has none. */
  avatarId: string;
  contentRating: string;
  /** Optimistic-concurrency version stamp of the actor row. */
  contentVersion: number;
  avatarFocusX: number;
  avatarFocusY: number;
  growthMode: string;
  llmAssistEnabled: boolean;
  arcStage: string;
  arcDescription: string;
  recentEntries: CharacterEditRecentEntry[];
  voiceDescription: string;
  voiceSampleAssetId: string | null;
  voiceSampleMimeType: string | null;
  voiceSampleFilename: string | null;
  actorPinProvider: string;
  actorPinModel: string;
  rigManifestAssetId: string;
  rigManifestName: string;
}

/**
 * The loader's outcome: the view-model, or the denial the htmx path shows —
 * `message` is the same "Character not found" text for the JSON 404,
 * `response` the exact HTML empty-state the serve path returns.
 */
export type CharacterEditFormLoad =
  | { ok: true; viewModel: CharacterEditFormViewModel }
  | { ok: false; message: string; response: Response };

/**
 * Run the ownership check first, then assemble the edit-form view-model.
 * @param characterId - actor id
 * @param database - database handle
 * @param viewer - who is asking; the form renders prompts and scenario, so it
 *   is owner-only (`admin.character` aside, per `checkActorOwnership`)
 * @returns the view-model, or the denial (`message` + the HTML empty-state)
 */
export async function loadCharacterEditFormViewModel(
  characterId: string,
  database: Kysely<DB>,
  viewer: ViewsViewer,
): Promise<CharacterEditFormLoad> {
  // A foreign character and a missing one render the same state, so the
  // response never reveals whether the id exists (banned-patterns: 404,
  // not 403, to avoid leaking resource existence).
  if (!(await checkActorOwnership(database, characterId, viewer.userId, viewer.userRole,))) {
    return notFound();
  }

  const actor = await database
    .selectFrom("actors",)
    .selectAll()
    .where("id", "=", characterId,)
    .executeTakeFirst();

  if (!actor) {
    return notFound();
  }

  // buildEditFormHtml applies escapeHtml/escapeAttr internally to all
  // user-controlled fields, so pass the raw DB values (not pre-escaped).
  const voice = await readVoiceBinding({ database, actorId: characterId, },);
  const actorPin = parseChatPin(actor.settings,);

  // character_arc is keyed 1:1 on actor_id; missing row means "introduction".
  const arc = await database
    .selectFrom("character_arc",)
    .select(["current_stage", "stage_description",],)
    .where("actor_id", "=", characterId,)
    .executeTakeFirst();

  // Recent applied growth entries, newest first (player-safe: only
  // axis/reason/recorded_at reach the template — no pending proposals, no
  // before/after payloads).
  const recentRows = await database
    .selectFrom("growth_log",)
    .select(["axis", "reason", "recorded_at",],)
    .where("actor_id", "=", characterId,)
    .where("status", "=", "applied",)
    .orderBy("recorded_at", "desc",)
    .limit(5,)
    .execute();

  let rigManifestAssetId = "";
  let rigManifestName = "";
  try {
    const rigLink = await database
      .selectFrom("asset_links",)
      .innerJoin("assets", "assets.id", "asset_links.asset_id",)
      .select(["asset_links.asset_id as manifestAssetId", "assets.filename as manifestFilename",],)
      .where("asset_links.entity_type", "=", "actor",)
      .where("asset_links.entity_id", "=", characterId,)
      .where("asset_links.label", "=", "rig_manifest",)
      .where("asset_links.archived_at", "is", null,)
      .orderBy("asset_links.sort_order", "asc",)
      .orderBy("asset_links.created_at", "asc",)
      .executeTakeFirst();

    if (rigLink) {
      rigManifestAssetId = rigLink.manifestAssetId;
      rigManifestName = rigLink.manifestFilename ?? "";
    }
  } catch {
    // fail-null: rig section is additive
  }

  return {
    ok: true,
    viewModel: {
      characterId,
      name: actor.display_name ?? "",
      desc: actor.description ?? "",
      systemPrompt: actor.system_prompt ?? "",
      personality: actor.personality ?? "",
      appearance: (actor as { appearance?: string | null }).appearance ?? "",
      defaultOutfit: (actor as { default_outfit?: string | null }).default_outfit ?? "",
      welcome: actor.welcome_message ?? "",
      alternateGreetings: parseAlternateGreetings(actor.alternate_greetings,),
      scenario: actor.scenario ?? "",
      mesExample: actor.mes_example ?? "",
      postHistory: actor.post_history_instructions ?? "",
      avatarId: actor.avatar_asset_id || "",
      contentRating: (actor.content_rating as string | null) ?? "sfw",
      contentVersion: actor.row_version,
      avatarFocusX: actor.avatar_focus_x ?? 50,
      avatarFocusY: actor.avatar_focus_y ?? 50,
      growthMode: (actor as { growth_mode?: string | null }).growth_mode ?? "dynamic",
      llmAssistEnabled: Boolean((actor as { llm_assist_enabled?: number | null }).llm_assist_enabled ?? 0,),
      arcStage: arc?.current_stage ?? "introduction",
      arcDescription: arc?.stage_description ?? "",
      recentEntries: recentRows.map((r,) => ({
        axis: r.axis,
        reason: r.reason,
        recorded_at: r.recorded_at,
      })),
      voiceDescription: voice.description ?? "",
      voiceSampleAssetId: voice.sampleAssetId,
      voiceSampleMimeType: voice.sampleMimeType,
      voiceSampleFilename: voice.sampleFilename,
      actorPinProvider: actorPin.provider ?? "",
      actorPinModel: actorPin.model ?? "",
      rigManifestAssetId,
      rigManifestName,
    },
  };
}

/**
 * The shared denial for a foreign or missing character: the exact HTML
 * empty-state the htmx path has always served, plus the same text for the
 * JSON 404.
 * @returns the not-found load outcome
 */
function notFound(): CharacterEditFormLoad {
  const message = "Character not found";
  return {
    ok: false,
    message,
    response: htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">⚠️</div>
      <div class="title">${message}</div>
    </div>`,),
  };
}
