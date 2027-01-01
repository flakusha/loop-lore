// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { type ViewsViewer, } from "./access";
import {
  loadCharacterChatListViewModel,
  loadCharactersGridViewModel,
  serveCharacterChatListDb,
  serveCharacterEditForm,
  serveCharactersGrid,
} from "./characters";
import {
  type ChatListViewer,
  loadChatsListViewModel,
  loadChatsSearchViewModel,
  serveChatsListDb,
  serveChatsSearch,
} from "./chats";
import { loadGalleryGridViewModel, serveGalleryGrid, } from "./gallery";
import { htmlResponse, } from "./layout";
import { jsonViewModelResponse, negotiateFragment, } from "./negotiate";
import { loadGallerySearchViewModel, serveCharactersSearch, serveGallerySearch, serveWorldsSearch, } from "./search";
import { loadCharacterEditFormViewModel, } from "./view-models/character-edit-form";
import {
  loadCharactersSearchViewModel,
  loadWorldsSearchViewModel,
} from "./view-models/plugin-dynamic-pages";
import { loadWorldDetailAccessedViewModel, } from "./view-models/world-detail";
import { loadWorldsListViewModel, serveWorldsListDb, } from "./worlds";
import { renderWorldDetailContent, } from "./worlds-detail";

/**
 * The viewer behind `/dynamic/chats/*`, or the 401 the auth middleware
 * returns. Anonymous callers must not reach either chat loader: both branches
 * (JSON and htmx) read the same private data.
 * @param ctx
 * @returns the viewer, or a Response to send back
 */
function chatListViewer(ctx: unknown,): ChatListViewer | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  const userRole = requestAuth(ctx,).userRole;
  return { userId, isAdmin: can(userRole ?? null, "admin.chat",), };
}

/**
 * The viewer behind `/dynamic/characters/*`, or the 401 the auth middleware
 * returns. Anonymous callers must not reach the grid, the edit form or the
 * chat list: the grid reads actor rows and the edit form renders system
 * prompts, both under the same ownership rule.
 * @param ctx
 * @returns the viewer, or a Response to send back
 */
function characterViewer(ctx: unknown,): ViewsViewer | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  return { userId, userRole: requestAuth(ctx,).userRole ?? null, };
}

const ok200 = { response: { 200: SuccessResponse, }, };
const ok200Auth = { response: { 200: SuccessResponse, 401: ErrorResponse, }, };
const ok200Auth404 = { response: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, }, };

/**
 * @param ctx
 * @param jsonEnabled
 * @returns the JSON preference, or the redirect Response to send back
 */
function fragmentGate(ctx: { request: Request }, jsonEnabled: boolean,): { wantsJson: boolean } | Response {
  const { wantsJson, redirect, } = negotiateFragment(ctx, jsonEnabled,);
  return redirect ?? { wantsJson, };
}

/**
 * @param ctx
 * @param jsonEnabled
 * @param viewerOf
 * @returns wantsJson + viewer, or the Response (redirect/401) to send back
 */
function guardedFragment<V,>(
  ctx: { request: Request },
  jsonEnabled: boolean,
  viewerOf: (ctx: unknown,) => V | Response,
): { wantsJson: boolean; viewer: V } | Response {
  const gate = fragmentGate(ctx, jsonEnabled,);
  if (gate instanceof Response) { return gate; }
  const viewer = viewerOf(ctx,);
  return viewer instanceof Response ? viewer : { wantsJson: gate.wantsJson, viewer, };
}

/**
 * @param ctx
 * @returns the caller actor the gallery/worlds loaders scope by
 */
function actorArgs(ctx: unknown,): [string | null, string | null,] {
  const auth = requestAuth(ctx,);
  return [auth.userId, auth.userRole,];
}

/**
 * @param ctx
 * @returns the actor fields in loader-args-object shape
 */
function actorLoad(
  ctx: unknown,
): { actorId: string | null; actorRole: string | null } {
  const [actorId, actorRole,] = actorArgs(ctx,);
  return { actorId, actorRole, };
}

/**
 * @param database
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { dynamic: { characters: { ...; }; }; } & ... 9 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function dynamicRoutes(database: Kysely<DB>,) {
  // Chats are private per user: every branch (JSON view-model and htmx
  // fragment) needs a viewer, and the loaders scope the query to it.
  /**
   * @param load
   * @param serve
   * @returns the handler for a `/dynamic/chats/*` partial
   */
  const chatsHandler = (
    load: (args: { database: Kysely<DB>; params: URLSearchParams; viewer: ChatListViewer },) => Promise<unknown>,
    serve: (database: Kysely<DB>, params: URLSearchParams, viewer: ChatListViewer,) => Promise<Response>,
  ) =>
  async (ctx: { request: Request },) => {
    const gate = guardedFragment(ctx, true, chatListViewer,);
    if (gate instanceof Response) { return gate; }
    const { wantsJson, viewer, } = gate;
    const url = new URL(ctx.request.url,);
    if (wantsJson) {
      return jsonViewModelResponse(await load({ database, params: url.searchParams, viewer, },),);
    }

    return await serve(database, url.searchParams, viewer,);
  };

  return new Elysia({ name: "views-dynamic", },)
    // ── Dynamic partials (server-rendered data) ─────────────
    .get("/dynamic/characters/grid", async (ctx,) => {
      const gate = guardedFragment(ctx, true, characterViewer,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, viewer, } = gate;

      if (wantsJson) {
        return jsonViewModelResponse(await loadCharactersGridViewModel(database, viewer,),);
      }

      return await serveCharactersGrid(database, viewer,);
    }, ok200Auth,)
    .get("/dynamic/gallery/grid", async (ctx,) => {
      const gate = fragmentGate(ctx, true,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, } = gate;

      const url = new URL(ctx.request.url,);
      if (wantsJson) {
        const load = await loadGalleryGridViewModel({
          database,
          params: url.searchParams,
          ...actorLoad(ctx,),
        },);

        if (!load.ok) {
          return jsonViewModelResponse({ error: load.error, },);
        }

        return jsonViewModelResponse(load.viewModel,);
      }

      return await serveGalleryGrid(database, url.searchParams, ...actorArgs(ctx,),);
    }, ok200,)
    .get("/dynamic/worlds/list", async (ctx,) => {
      const gate = fragmentGate(ctx, true,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, } = gate;

      if (wantsJson) {
        return jsonViewModelResponse(
          await loadWorldsListViewModel(database, ...actorArgs(ctx,),),
        );
      }

      return await serveWorldsListDb(database, ...actorArgs(ctx,), requestAuth(ctx,).t,);
    }, ok200,)
    // HTMX search endpoints
    .get("/dynamic/gallery/search", async (ctx,) => {
      const gate = fragmentGate(ctx, true,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, } = gate;

      const url = new URL(ctx.request.url,);
      if (wantsJson) {
        return jsonViewModelResponse(
          await loadGallerySearchViewModel({
            database,
            params: url.searchParams,
            ...actorLoad(ctx,),
          },),
        );
      }

      return await serveGallerySearch(database, url.searchParams, ...actorArgs(ctx,),);
    }, ok200,)
    .get("/dynamic/characters/search", async (ctx,) => {
      const gate = guardedFragment(ctx, true, characterViewer,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, viewer, } = gate;
      // Same ownership rule as the grid: this fragment lists the same actor
      // rows, so it must not become a way around the grid's scoping.

      const url = new URL(ctx.request.url,);
      if (wantsJson) {
        return jsonViewModelResponse(
          await loadCharactersSearchViewModel({ database, params: url.searchParams, viewer, },),
        );
      }

      return await serveCharactersSearch(database, url.searchParams, viewer,);
    }, ok200Auth,)
    .get("/dynamic/worlds/search", async (ctx,) => {
      const gate = fragmentGate(ctx, true,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, } = gate;

      const url = new URL(ctx.request.url,);
      if (wantsJson) {
        return jsonViewModelResponse(
          await loadWorldsSearchViewModel({ database, params: url.searchParams, ...actorLoad(ctx,), },),
        );
      }

      return await serveWorldsSearch(
        database,
        url.searchParams,
        ...actorArgs(ctx,),
        requestAuth(ctx,).t,
      );
    }, ok200,)
    .get("/dynamic/chats/list", chatsHandler(loadChatsListViewModel, serveChatsListDb,), ok200Auth,)
    .get("/dynamic/chats/search", chatsHandler(loadChatsSearchViewModel, serveChatsSearch,), ok200Auth,)
    .get("/dynamic/worlds/:id/detail", async (ctx,) => {
      const gate = fragmentGate(ctx, true,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, } = gate;

      // Timeline branch to scope events to (?timeline=<world_timelines.id>);
      // absent/unknown falls back to the prime branch inside the loader.
      const timeline = (() => {
        const query = ctx.query as { timeline?: unknown };
        return typeof query.timeline === "string" ? query.timeline : null;
      })();

      const load = await loadWorldDetailAccessedViewModel(
        ctx.params.id,
        database,
        ...actorArgs(ctx,),
        timeline,
        requestAuth(ctx,).t,
      );

      if (!load.ok) {
        return wantsJson
          ? jsonError({ message: load.message, status: HttpStatus.NotFound, },)
          : load.response;
      }

      return wantsJson
        ? jsonViewModelResponse(load.viewModel,)
        : htmlResponse(renderWorldDetailContent(load.viewModel,),);
    }, {
      query: t.Object({ timeline: t.Optional(t.String({ maxLength: 64, },),), },),
      response: { 200: SuccessResponse, 404: ErrorResponse, 422: ErrorResponse, },
    },)
    .get("/dynamic/characters/:id/edit-form", async (ctx,) => {
      const gate = guardedFragment(ctx, true, characterViewer,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, viewer, } = gate;

      if (wantsJson) {
        const load = await loadCharacterEditFormViewModel(ctx.params.id, database, viewer,);
        if (!load.ok) {
          return jsonError({ message: load.message, status: HttpStatus.NotFound, },);
        }

        return jsonViewModelResponse(load.viewModel,);
      }

      return await serveCharacterEditForm(
        ctx.params.id,
        database,
        viewer,
        ctx.request,
        requestAuth(ctx,).t,
      );
    }, ok200Auth404,)
    .get("/dynamic/characters/:id/chat-list", async (ctx,) => {
      const gate = guardedFragment(ctx, true, characterViewer,);
      if (gate instanceof Response) { return gate; }
      const { wantsJson, viewer, } = gate;

      if (wantsJson) {
        return jsonViewModelResponse(
          await loadCharacterChatListViewModel(ctx.params.id, database, viewer,),
        );
      }

      return await serveCharacterChatListDb(ctx.params.id, database, viewer,);
    }, ok200Auth,);
}
