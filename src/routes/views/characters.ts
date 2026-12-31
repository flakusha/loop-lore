// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 270

import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import { parseAlternateGreetings, } from "../../characters/greetings";
import { ActorType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { parseChatPin, } from "../../generation/routing/pool";
import { getNonce, } from "../../middleware/csp-nonce";
import { escapeLike, } from "../../search/query";
import { sqliteUtcToIso, } from "../../utils/date";
import { checkActorOwnership, } from "../actor-auth";
import { readVoiceBinding, } from "../characters/voice";
import { type ViewsViewer, visibleCharactersTo, visibleChatsTo, } from "./access";
import { buildEditFormHtml, } from "./character-edit-form";
import { escapeHtmlAndJsString, } from "./escape-html";
import { applyI18n, escapeHtml, htmlResponse, } from "./layout";
import type { CharactersGridViewModel, } from "./view-models/characters-grid";
import { buildCharactersGridViewModel, } from "./view-models/characters-grid";

/**
 * @param reviewState
 */
function reviewBadgeClass(reviewState: string,): string {
  return reviewState === "approved"
    ? "badge-success"
    : reviewState === "rejected"
    ? "badge-danger"
    : "badge-warning";
}

/**
 * Render the characters grid fragment from its view-model.
 * @param viewModel
 */
function renderCharactersGrid(viewModel: CharactersGridViewModel,): string {
  const { characters, } = viewModel;
  if (characters.length === 0) {
    return `<div class="empty-state" style="padding: var(--space-12)" data-testid="characters-empty">
      <div class="icon">👤</div>
      <div class="title">No characters found</div>
      <div class="description">Create your first character to start roleplaying.</div>
    </div>`;
  }

  return characters.map((character,) => {
    const avatar = character.avatarUrl
      ? `<img src="${escapeHtml(character.avatarUrl,)}" alt="Avatar" />`
      : "<span>👤</span>";

    const name = escapeHtml(character.displayName,);
    const desc = escapeHtml(character.description,);
    const badgeLabel = escapeHtml(character.reviewState.replace(/_/g, " ",),);
    const idHtml = escapeHtml(character.id,);
    const idJs = escapeHtmlAndJsString(character.id,);
    return `<div class="character-card" x-on:click="window.selectCharacterCard('${idJs}')" data-testid="character-card-${idHtml}">
      <div class="card-img">${avatar}</div>
      <div class="card-body">
        <div class="name">${name}</div>
        <div class="description">${desc}</div>
        <span class="review-badge ${
      reviewBadgeClass(character.reviewState,)
    }" style="font-size: 11px; padding: 2px 6px; border-radius: 4px; display: inline-block; margin-top: 4px">${badgeLabel}</span>
      </div>
    </div>`;
  },).join("",);
}

/**
 * @param database - database handle
 * @param viewer - who is asking; only owned characters are listed
 * @returns the characters grid view-model: the query plus the pure projection,
 *   shared by the HTML fragment and the `application/json` branch
 */
async function loadCharactersGridViewModel(
  database: Kysely<DB>,
  viewer: ViewsViewer,
): Promise<CharactersGridViewModel> {
  const actors = await database
    .selectFrom("actors",)
    .selectAll()
    .where("actor_type", "!=", ActorType.User,)
    .where(visibleCharactersTo(viewer,),)
    .orderBy("display_name", "asc",)
    .limit(200,)
    .execute();

  return buildCharactersGridViewModel({ actors, },);
}

/**
 * @param database - database handle
 * @param viewer - who is asking; only owned characters are listed
 * @returns the characters grid HTML response
 */
async function serveCharactersGrid(database: Kysely<DB>, viewer: ViewsViewer,): Promise<Response> {
  return htmlResponse(renderCharactersGrid(await loadCharactersGridViewModel(database, viewer,),),);
}

/**
 * @param characterId - actor id
 * @param database - database handle
 * @param viewer - who is asking; the form renders prompts and scenario, so it
 *   is owner-only (`admin.character` aside, per `checkActorOwnership`)
 * @param request - incoming request (CSP nonce source)
 * @param t - request translator; resolves the journal section {{{t(...)}}} directives (FE-027)
 * @returns the edit form HTML response
 */
async function serveCharacterEditForm(
  characterId: string,
  database: Kysely<DB>,
  viewer: ViewsViewer,
  request?: Request,
  t?: (key: string,) => string,
): Promise<Response> {
  // A foreign character and a missing one render the same state, so the
  // response never reveals whether the id exists (banned-patterns: 404,
  // not 403, to avoid leaking resource existence).
  if (!(await checkActorOwnership(database, characterId, viewer.userId, viewer.userRole,))) {
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">⚠️</div>
      <div class="title">Character not found</div>
    </div>`,);
  }

  const actor = await database
    .selectFrom("actors",)
    .selectAll()
    .where("id", "=", characterId,)
    .executeTakeFirst();

  if (!actor) {
    return htmlResponse(`<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">⚠️</div>
      <div class="title">Character not found</div>
    </div>`,);
  }

  // buildEditFormHtml applies escapeHtml/escapeAttr internally to all
  // user-controlled fields, so pass the raw DB values (not pre-escaped).
  const name = actor.display_name ?? "";
  const desc = actor.description ?? "";
  const systemPrompt = actor.system_prompt ?? "";
  const personality = actor.personality ?? "";
  const appearance = (actor as { appearance?: string | null }).appearance ?? "";
  const defaultOutfit = (actor as { default_outfit?: string | null }).default_outfit ?? "";
  const welcome = actor.welcome_message ?? "";
  const alternateGreetings = parseAlternateGreetings(actor.alternate_greetings,);
  const scenario = actor.scenario ?? "";
  const mesExample = actor.mes_example ?? "";
  const postHistory = actor.post_history_instructions ?? "";
  const avatarHtml = actor.avatar_asset_id
    ? `<img src="/api/v1/assets/${
      escapeHtml(actor.avatar_asset_id,)
    }/thumb" style="width:100%;height:100%;object-fit:cover" alt="Avatar" />`
    : "<span>👤</span>";

  const avatarId = actor.avatar_asset_id || "";
  const avatarRemoveBtn = actor.avatar_asset_id
    ? '<button type="button" class="btn btn-danger" x-on:click="window.clearAvatar()">Remove</button>'
    : "";

  const contentRating = (actor.content_rating as string | null) ?? "sfw";
  const avatarFocusX = actor.avatar_focus_x ?? 50;
  const avatarFocusY = actor.avatar_focus_y ?? 50;
  const growthMode = (actor as { growth_mode?: string | null }).growth_mode ?? "dynamic";
  const llmAssistEnabled = Boolean((actor as { llm_assist_enabled?: number | null }).llm_assist_enabled ?? 0,);
  // character_arc is keyed 1:1 on actor_id; missing row means "introduction".
  const arc = await database
    .selectFrom("character_arc",)
    .select(["current_stage", "stage_description",],)
    .where("actor_id", "=", characterId,)
    .executeTakeFirst();

  // Recent applied growth entries, newest first (server-rendered, player-safe:
  // only axis/reason/recorded_at reach the template — no pending proposals,
  // no before/after payloads).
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

  const rawNonce = request ? getNonce(request,) : null;
  const cspNonce = rawNonce ?? undefined;
  const voice = await readVoiceBinding({ database, actorId: characterId, },);
  const actorPin = parseChatPin(actor.settings,);
  return htmlResponse(applyI18n(
    buildEditFormHtml({
      name,
      desc,
      systemPrompt,
      personality,
      appearance,
      defaultOutfit,
      welcome,
      alternateGreetings,
      scenario,
      mesExample,
      postHistory,
      avatarHtml,
      avatarId,
      avatarRemoveBtn,
      characterId,
      contentRating,
      contentVersion: actor.row_version,
      avatarFocusX,
      avatarFocusY,
      growthMode,
      llmAssistEnabled,
      arcStage: arc?.current_stage ?? "introduction",
      arcDescription: arc?.stage_description ?? "",
      recentEntries: recentRows.map((r,) => ({
        axis: r.axis,
        reason: r.reason,
        recordedAt: r.recorded_at,
      })),
      voiceDescription: voice.description ?? "",
      voiceSampleAssetId: voice.sampleAssetId ?? "",
      voiceSampleMimeType: voice.sampleMimeType,
      voiceSampleFilename: voice.sampleFilename,
      actorPinProvider: actorPin.provider ?? "",
      actorPinModel: actorPin.model ?? "",
      rigManifestAssetId,
      rigManifestName,
    }, { cspNonce, },),
    t,
  ),);
}

/**
 * @param slug - chat name search substring
 * @param database - database handle
 * @param viewer - who is asking; only their own chats match
 * @returns the chat list fragment response
 */
export async function loadCharacterChatListViewModel(
  slug: string,
  database: Kysely<DB>,
  viewer: ViewsViewer,
): Promise<any[]> {
  const chats = await database
    .selectFrom("chats",)
    .selectAll()
    .where(visibleChatsTo(viewer,),)
    .where(sql<boolean>`name like ${`%${escapeLike(slug,)}%`} escape '\\'`,)
    .orderBy("updated_at", "desc",)
    .limit(50,)
    .execute();

  return chats;
}

async function serveCharacterChatListDb(
  slug: string,
  database: Kysely<DB>,
  viewer: ViewsViewer,
): Promise<Response> {
  const chats = await loadCharacterChatListViewModel(slug, database, viewer,);

  if (chats.length === 0) {
    return htmlResponse(
      `<div class="empty-state" style="padding:var(--space-12)"><div class="icon">💬</div><div class="title">No chats yet</div></div>`,
    );
  }

  const items = Array.from(chats, (c,) => {
    const name = escapeHtml(c.name,);
    const idHtml = escapeHtml(c.id,);
    const idJs = escapeHtmlAndJsString(encodeURIComponent(c.id,),);
    // SQLite stores `datetime('now')` as "YYYY-MM-DD HH:MM:SS" (no zone);
    // interpret as UTC so the browser renders the user's own zone.
    // sqliteUtcToIso returns "" for empty/invalid — renders no stamp
    // instead of 500ing the fragment on one bad row.
    const iso = sqliteUtcToIso(c.updated_at ?? "",);
    return `<div class="chat-item" x-on:click="window.location.assign('/views/chat?chatid=${idJs}')" data-testid="chat-item-${idHtml}">
      <div class="chat-info"><h4 class="chat-name">${name}</h4><p class="chat-preview">No messages yet</p></div>
      <span class="chat-time"><time datetime="${iso}" data-client-date="date">${iso}</time></span>
    </div>`;
  },).join("",);

  return htmlResponse(items,);
}

export {
  loadCharactersGridViewModel,
  serveCharacterChatListDb,
  serveCharacterEditForm,
  serveCharactersGrid,
};
