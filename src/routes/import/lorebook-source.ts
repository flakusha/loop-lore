// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/lorebook-source.ts
//
// Lorebook search + import routes for remote sources with the lorebook
// capability: search forwards to the source, import downloads a lorebook
// and appends its entries to an owned actor (no new actor row).

import { type Context, Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { ChubSource, } from "../../characters/sources/chub";
import { SourceBlockedError, SourceRateLimitedError, } from "../../characters/sources/rate-limiter";
import { defaultCharacterSources, } from "../../characters/sources/registry";
import type { CharacterSource, SourceSearchQuery, } from "../../characters/sources/types";
import { isLorebookSource, } from "../../characters/sources/types";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import { authenticate, } from "../../middleware/auth";
import { can, } from "../../users/permissions";
import {
  CharacterSourceProviderParams,
  CharacterSourceSearchQuery,
  ErrorResponse,
  ImportLorebookBody,
  SourceSearchResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonCreated, jsonError, jsonResponse, } from "../http-utils";
import { importLorebook, } from "./lorebook";

interface AuthContext {
  t?: TranslatorFn;
}
type Ctx = Context & AuthContext;

/** Plugin options. `sources` defaults to the built-in Chub source. */
export interface LorebookSourceRoutesOpts {
  database: Kysely<DB>;
  config: { auth: AuthConfig };
  sources?: CharacterSource[];
  fetchImpl?: typeof fetch;
}

const LOREBOOK_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Authenticate like `POST /actors/import`.
 * @returns auth context , or a ready-to-return 401 Response
 */
async function requireUser(
  ctx: { request: Request },
  database: Kysely<DB>,
  authConfig: AuthConfig,
): Promise<{ userId: string; userRole: string | null } | Response> {
  const authResult = await authenticate({ request: ctx.request, database, authConfig, },);
  if (authResult instanceof Response) { return authResult; }
  if (!authResult.context.userId) {
    return jsonError({
      message: "Missing or invalid Authorization header",
      status: HttpStatus.Unauthorized,
    },);
  }

  return { userId: authResult.context.userId, userRole: authResult.context.userRole, };
}

/** Map provider failures onto the public error surface. */
function sourceErrorResponse(error: unknown,): Response {
  if (error instanceof SourceBlockedError) {
    return jsonError({
      message: error.message,
      status: HttpStatus.ServiceUnavailable,
      data: { code: "source_blocked", retryAfterMs: error.retryAfterMs, },
    },);
  }

  if (error instanceof SourceRateLimitedError) {
    return jsonError({
      message: error.message,
      status: HttpStatus.TooManyRequests,
      data: { code: "rate_limited", retryAfterMs: error.retryAfterMs, },
    },);
  }

  const status = (error as { status?: unknown })?.status;
  if (status === 400) {
    return jsonError({
      message: error instanceof Error ? error.message : "invalid lorebook remoteId",
      status: HttpStatus.BadRequest,
    },);
  }

  return jsonError({
    message: error instanceof Error ? error.message : "source request failed",
    status: HttpStatus.BadGateway,
  },);
}

function tagList(value: string | string[] | undefined,): string[] | undefined {
  if (value === undefined) { return undefined; }
  const list = (Array.isArray(value,) ? value : value.split(",",)).map((s,) => s.trim()).filter(Boolean,);
  return list.length > 0 ? list : undefined;
}

function isValidLorebookRemoteId(remoteId: string,): boolean {
  const segments = remoteId.split("/",);
  return segments.length === 2 &&
    segments.every((s,) => LOREBOOK_SEGMENT_RE.test(s,) && s !== "." && s !== "..");
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function lorebookSourceRoutes(opts: LorebookSourceRoutesOpts, prefix = "/api",): Elysia {
  const { database, config, } = opts;
  const sources: CharacterSource[] = opts.sources ??
    (opts.fetchImpl ? [new ChubSource({ fetchImpl: opts.fetchImpl, },),] : defaultCharacterSources());

  const lorebookById = (id: string,) => {
    const source = sources.find((s,) => s.id === id);
    return source && isLorebookSource(source,) ? source : undefined;
  };

  return new Elysia({ name: "import-lorebook-source", },)
    .get(`${prefix}/character-sources/:provider/lorebook-search`, async (ctx: any,) => {
      const auth = await requireUser(ctx, database, config.auth,);
      if (auth instanceof Response) { return auth; }
      const source = lorebookById(ctx.params.provider,);
      if (!source) {
        return jsonError({ message: "unknown character source", status: HttpStatus.NotFound, },);
      }

      const query: SourceSearchQuery = {
        q: ctx.query.q,
        page: ctx.query.page,
        pageSize: ctx.query.pageSize,
        nsfw: ctx.query.nsfw ?? false,
        tags: tagList(ctx.query.tags,),
        excludeTags: tagList(ctx.query.excludeTags,),
        sort: ctx.query.sort,
      };

      try {
        return jsonResponse(await source.searchLorebooks(query,),);
      } catch (error) {
        return sourceErrorResponse(error,);
      }
    }, {
      params: CharacterSourceProviderParams,
      query: CharacterSourceSearchQuery,
      response: {
        200: SourceSearchResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        429: ErrorResponse,
        502: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Search source lorebooks",
        description: "Search lorebooks on a remote character source.",
        tags: ["Import",],
      },
    },)
    .post(`${prefix}/actors/:actorId/import-lorebook`, async (ctx,) => {
      const c = ctx as unknown as Ctx;
      const auth = await requireUser(ctx, database, config.auth,);
      if (auth instanceof Response) { return auth; }
      if (!can(auth.userRole, "import.own",)) {
        return jsonError({
          message: c.t?.("errors.forbidden",) ?? "Forbidden",
          status: HttpStatus.Forbidden,
        },);
      }

      const { provider, remoteId, } = ctx.body;
      const source = lorebookById(provider,);
      if (!source) {
        return jsonError({ message: "unknown character source", status: HttpStatus.NotFound, },);
      }

      if (!isValidLorebookRemoteId(remoteId,)) {
        return jsonError({ message: "invalid lorebook remoteId", status: HttpStatus.BadRequest, },);
      }

      const actor = await database.selectFrom("actors",).select("id",)
        .where("id", "=", ctx.params.actorId,).where("user_id", "=", auth.userId,).executeTakeFirst();

      if (!actor) {
        return jsonError({ message: "actor not found", status: HttpStatus.NotFound, },);
      }

      let data;
      try {
        data = await source.downloadLorebook(remoteId,);
      } catch (error) {
        return sourceErrorResponse(error,);
      }

      const warnings: string[] = [];
      const imported = await importLorebook(database, ctx.params.actorId, data, warnings,);
      return jsonCreated({ imported, warnings, },);
    }, {
      body: ImportLorebookBody,
      response: {
        200: t.Any(),
        201: t.Any(),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        429: ErrorResponse,
        502: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Import a lorebook into an actor",
        description: "Download a lorebook from a remote source and append its entries to an owned actor.",
        tags: ["Import",],
      },
    },);
}
