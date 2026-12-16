// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { requireWorldAccess, requireWorldOwner, } from "../worlds/access";
import { ALLOWED_VIEWS, } from "./constants";
import { escapeHtmlAndJsString, } from "./escape-html";
import { loadView, notFoundView, respond, } from "./layout";

/**
 * @param viewName
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the rendered view, or null when the view is not allow-listed or missing
 */
export function loadViewViewModel(
  viewName: string,
): { viewName: string } {
  return { viewName, };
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

  const title = viewName === "index" ? undefined : viewName.charAt(0,).toUpperCase() + viewName.slice(1,);
  return respond(content, isHtmx, title, userId, sessionId, request, t,);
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

  // The same placeholder fills two attribute positions and a URL path segment.
  // Encode first so the path stays one segment, then escape for the HTML attrs.
  const safeSlug = escapeHtmlAndJsString(encodeURIComponent(slug,),);
  content = content.replaceAll("{{characterSlug}}", () => safeSlug,);
  // Titles are escaped centrally in wrapWithLayout (HTML text context).
  return respond(content, isHtmx, `${slug} — Chats`, userId, sessionId, request, t,);
}

/**
 * @param slug
 * @param _chatId
 * @param isHtmx
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the rendered chat view for the character, or null when the view is missing
 */
export function loadCharacterChatViewModel(
  slug: string,
  _chatId: string,
): { slug: string; chatId: string } {
  return { slug, chatId: _chatId, };
}

function serveCharacterChat(
  slug: string,
  _chatId: string,
  isHtmx = false,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Response | null {
  const content = loadView("chat",);
  if (!content) { return null; }

  return respond(content, isHtmx, `${slug} — Chat`, userId, sessionId, request, t,);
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
  const canEditLicense = (await requireWorldOwner(
    database,
    worldId,
    userId ?? null,
    userRole ?? null,
  )) == null;

  content = content.replaceAll("{{worldId}}", () => escapeHtmlAndJsString(worldId,),);
  content = content.replaceAll("{{worldCanEdit}}", () => String(canEditLicense,),);
  return respond(content, isHtmx, "World — Details", userId, sessionId, request, t,);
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

  content = content.replaceAll("{{worldId}}", () => escapeHtmlAndJsString(worldId,),);
  return respond(content, isHtmx, "Edit World", userId, sessionId, request, t,);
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
  content = content.replaceAll("{{characterId}}", () => escapeHtmlAndJsString(encodeURIComponent(characterId,),),);
  return respond(content, isHtmx, "Edit Character", userId, sessionId, request, t,);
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
