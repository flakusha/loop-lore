// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 270

import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import { ActorType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { getNonce, } from "../../middleware/csp-nonce";
import { escapeLike, } from "../../search/query";
import { sqliteUtcToIso, } from "../../utils/date";
import { type ViewsViewer, visibleCharactersTo, visibleChatsTo, } from "./access";
import { buildEditFormHtml, } from "./character-edit-form";
import { escapeHtmlAndJsString, } from "./escape-html";
import { applyI18n, escapeHtml, htmlResponse, } from "./layout";
import { loadCharacterEditFormViewModel, } from "./view-models/character-edit-form";
import { type CharactersGridViewModel, } from "./view-models/characters-grid";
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
  const load = await loadCharacterEditFormViewModel(characterId, database, viewer,);
  if (!load.ok) { return load.response; }

  const v = load.viewModel;
  // Derived from the raw avatarId: the JSON view-model carries no HTML.
  const avatarHtml = v.avatarId
    ? `<img src="/api/v1/assets/${
      escapeHtml(v.avatarId,)
    }/thumb" style="width:100%;height:100%;object-fit:cover" alt="Avatar" />`
    : "<span>👤</span>";

  const avatarRemoveBtn = v.avatarId
    ? '<button type="button" class="btn btn-danger" x-on:click="window.clearAvatar()">Remove</button>'
    : "";

  const rawNonce = request ? getNonce(request,) : null;
  const cspNonce = rawNonce ?? undefined;
  return htmlResponse(applyI18n(
    buildEditFormHtml({
      name: v.name,
      desc: v.desc,
      systemPrompt: v.systemPrompt,
      personality: v.personality,
      appearance: v.appearance,
      defaultOutfit: v.defaultOutfit,
      welcome: v.welcome,
      alternateGreetings: v.alternateGreetings,
      scenario: v.scenario,
      mesExample: v.mesExample,
      postHistory: v.postHistory,
      avatarHtml,
      avatarId: v.avatarId,
      avatarRemoveBtn,
      characterId: v.characterId,
      contentRating: v.contentRating,
      contentVersion: v.contentVersion,
      avatarFocusX: v.avatarFocusX,
      avatarFocusY: v.avatarFocusY,
      growthMode: v.growthMode,
      llmAssistEnabled: v.llmAssistEnabled,
      arcStage: v.arcStage,
      arcDescription: v.arcDescription,
      recentEntries: v.recentEntries.map((r,) => ({
        axis: r.axis,
        reason: r.reason,
        recordedAt: r.recorded_at,
      })),
      voiceDescription: v.voiceDescription,
      voiceSampleAssetId: v.voiceSampleAssetId ?? "",
      voiceSampleMimeType: v.voiceSampleMimeType,
      voiceSampleFilename: v.voiceSampleFilename,
      actorPinProvider: v.actorPinProvider,
      actorPinModel: v.actorPinModel,
      rigManifestAssetId: v.rigManifestAssetId,
      rigManifestName: v.rigManifestName,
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
