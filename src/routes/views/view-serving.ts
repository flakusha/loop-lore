// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { requireWorldAccess, requireWorldOwner, } from "../worlds/access";
import { ALLOWED_VIEWS, } from "./constants";
import { escapeHtmlAndJsString, } from "./escape-html";
import { loadView, notFoundView, respond, } from "./layout";
import { jsonViewModelResponse, wantsJsonViewModel, } from "./negotiate";
import {
  buildCharacterChatListViewModel,
  buildCharacterChatViewModel,
  buildCharacterEditViewModel,
} from "./view-models/character-pages";
import { buildStaticPageViewModel, } from "./view-models/static-page";
import { buildWorldDetailViewModel, buildWorldEditViewModel, } from "./view-models/world-pages";

/** @param request - the incoming request, when the caller has one */
function wantsJson(request?: Request | null,): boolean {
  return request ? wantsJsonViewModel({ accept: request.headers.get("Accept",), },) : false;
}

function serveView(
  viewName: string,
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Response | null {
  viewName = viewName === "assets" ? "gallery" : viewName;
  if (!ALLOWED_VIEWS.has(viewName,)) { return null; }

  const content = loadView(viewName,);
  if (!content) { return null; }

  const model = buildStaticPageViewModel({ viewName, },);
  if (wantsJson(request,)) { return jsonViewModelResponse(model,); }

  return respond(content, isHtmx, model.title ?? undefined, userId, sessionId, request, t,);
}

/**
 * @param slug
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the rendered character chat list, or null when the view is missing
 */
function serveCharacterChatList(
  slug: string,
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Response | null {
  let content = loadView("character-chat-list",);
  if (!content) { return null; }

  const model = buildCharacterChatListViewModel({ slug, },);
  if (wantsJson(request,)) { return jsonViewModelResponse(model,); }

  // The same placeholder fills two attribute positions and a URL path segment.
  // Encode first so the path stays one segment, then escape for the HTML attrs.
  const safeSlug = escapeHtmlAndJsString(encodeURIComponent(model.slug,),);
  content = content.replaceAll("{{characterSlug}}", () => safeSlug,);
  // Titles are escaped centrally in wrapWithLayout (HTML text context).
  return respond(content, isHtmx, model.title, userId, sessionId, request, t,);
}

/**
 * @param slug
 * @param chatId
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the rendered chat view for the character, or null when the view is missing
 */

function serveCharacterChat(
  slug: string,
  chatId: string,
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Response | null {
  const content = loadView("chat",);
  if (!content) { return null; }

  const model = buildCharacterChatViewModel({ slug, chatId, },);
  if (wantsJson(request,)) { return jsonViewModelResponse(model,); }

  return respond(content, isHtmx, model.title, userId, sessionId, request, t,);
}

/**
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the rendered worlds list view, or null when the view is missing
 */
function serveWorldsList(
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Response | null {
  return serveView("worlds", isHtmx, userId, sessionId, request, t,);
}

/**
 * @param worldId
 * @param database
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @param userRole
 * @returns the rendered world detail view, not-found page when no such world exists
 */
async function serveWorldDetail(
  worldId: string,
  database: Kysely<DB>,
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
  userRole?: string | null,
): Promise<Response | null> {
  // Same rule as the world-detail data fragment: no shell for a world the
  // caller may not view, so an outsider cannot probe ids for existence.
  if (await requireWorldAccess(database, worldId, userId ?? null, userRole ?? null,)) {
    return notFoundView("World not found", isHtmx, "World not found", userId, sessionId, request,);
  }

  let content = loadView("world-detail",);
  if (!content) { return null; }

  // License controls mirror the license routes: GET is gated by
  // requireWorldAccess (just checked), PUT by requireWorldOwner. Show them
  // only to a viewer who could both read and write the license.
  const model = buildWorldDetailViewModel({
    worldId,
    canEditLicense: (await requireWorldOwner(
      database,
      worldId,
      userId ?? null,
      userRole ?? null,
    )) == null,
  },);

  if (wantsJson(request,)) { return jsonViewModelResponse(model,); }

  content = content.replaceAll("{{worldId}}", () => escapeHtmlAndJsString(model.worldId,),);
  content = content.replaceAll("{{worldCanEdit}}", () => String(model.canEditLicense,),);
  return respond(content, isHtmx, model.title, userId, sessionId, request, t,);
}

/**
 * @param worldId
 * @param database
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the rendered world edit view, not-found page when no such world exists
 */
async function serveWorldEdit(
  worldId: string,
  database: Kysely<DB>,
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Promise<Response | null> {
  const world = await database.selectFrom("worlds",).select("id",).where("id", "=", worldId,).executeTakeFirst();
  if (!world) { return notFoundView("World not found", isHtmx, "World not found", userId, sessionId, request,); }

  let content = loadView("world-edit",);
  if (!content) { return null; }

  const model = buildWorldEditViewModel({ worldId, },);
  if (wantsJson(request,)) { return jsonViewModelResponse(model,); }

  content = content.replaceAll("{{worldId}}", () => escapeHtmlAndJsString(model.worldId,),);
  return respond(content, isHtmx, model.title, userId, sessionId, request, t,);
}

/**
 * @param characterId
 * @param database
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the rendered character edit view, not-found page when no such character exists
 */
async function serveCharacterEdit(
  characterId: string,
  database: Kysely<DB>,
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Promise<Response | null> {
  const actor = await database
    .selectFrom("actors",)
    .select("id",)
    .where("id", "=", characterId,)
    .executeTakeFirst();

  if (!actor) {
    return notFoundView(
      "Character not found",
      isHtmx,
      "Character not found",
      userId,
      sessionId,
      request,
    );
  }

  let content = loadView("character-edit",);
  if (!content) { return null; }

  // Same contract as the slug/worldId sinks above: the id lands in an HTML
  // attribute AND an htmx URL path, so encode the path segment and escape.
  const model = buildCharacterEditViewModel({ characterId, },);
  if (wantsJson(request,)) { return jsonViewModelResponse(model,); }

  content = content.replaceAll(
    "{{characterId}}",
    () => escapeHtmlAndJsString(encodeURIComponent(model.characterId,),),
  );

  return respond(content, isHtmx, model.title, userId, sessionId, request, t,);
}

export {
  serveCharacterChat,
  serveCharacterChatList,
  serveCharacterEdit,
  serveView,
  serveWorldDetail,
  serveWorldEdit,
  serveWorldsList,
};
