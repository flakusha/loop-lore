// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/remote.ts
//
// Remote character-source routes mounted alongside the multipart import
// route: list providers, search one provider, and import a remote
// character by provider + remote id through the shared bytes seam.

import { type Context, Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { SourceBlockedError, SourceRateLimitedError, } from "../../characters/sources/rate-limiter";
import { defaultCharacterSources, } from "../../characters/sources/registry";
import type { CharacterSource, SourceSearchQuery, } from "../../characters/sources/types";
import type { AuthConfig, Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import { authenticate, } from "../../middleware/auth";
import { canAccessNsfw, } from "../../middleware/nsfw-gate";
import { can, } from "../../users/permissions";
import { jsonParseOr, } from "../../utils";
import {
  CharacterSourceProviderParams,
  CharacterSourceSearchQuery,
  CharacterSourceSummary,
  ErrorResponse,
  ImportRemoteBody,
  SourceSearchResponse,
} from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { importFromBytes, } from "./handle";
import type { ImportBytesProvenance, } from "./types";

/** Auth fields injected by the global derive; kept out of Elysia inferred ctx. */
interface AuthContext {
  t?: TranslatorFn;
}
type Ctx = Context & AuthContext;

/** Plugin options. `sources` defaults to the built-in Chub source. */
export interface RemoteImportRoutesOpts {
  database: Kysely<DB>;
  config: { auth: AuthConfig; assets?: { uploadDir?: string }; nsfw?: Config["nsfw"] };
  sources?: CharacterSource[];
}

const SOURCE_LABELS: Record<string, string> = { chub: "Chub.ai", };

/**
 * Authenticate like `POST /actors/import`: direct `authenticate()` call,
 * session user id required.
 * @returns the auth context, or a ready-to-return 401 Response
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

  return jsonError({
    message: error instanceof Error ? error.message : "source request failed",
    status: HttpStatus.BadGateway,
  },);
}

/** Normalise a repeated-param or comma-separated query value to a tag list. */
function tagList(value: string | string[] | undefined,): string[] | undefined {
  if (value === undefined) { return undefined; }
  const list = (Array.isArray(value,) ? value : value.split(",",)).map((s,) => s.trim()).filter(Boolean,);
  return list.length > 0 ? list : undefined;
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function remoteImportRoutes(opts: RemoteImportRoutesOpts, prefix = "/api",): Elysia {
  const { database, config, } = opts;
  const uploadDir = config.assets?.uploadDir;
  const sources: CharacterSource[] = opts.sources ?? defaultCharacterSources();
  const byId = (id: string,): CharacterSource | undefined => sources.find((s,) => s.id === id);

  return new Elysia({ name: "import-remote", },)
    .get(`${prefix}/character-sources`, async (ctx: any,) => {
      const auth = await requireUser(ctx, database, config.auth,);
      if (auth instanceof Response) { return auth; }
      return jsonResponse(sources.map((s,) => ({
        id: s.id,
        label: SOURCE_LABELS[s.id] ?? s.id,
        health: s.health(),
      })),);
    }, {
      response: {
        200: t.Array(CharacterSourceSummary,),
        401: ErrorResponse,
      },
      detail: {
        summary: "List character sources",
        description: "List the remote character sources available for search and import, with each provider health.",
        tags: ["Import",],
      },
    },)
    .get(`${prefix}/character-sources/:provider/search`, async (ctx: any,) => {
      const auth = await requireUser(ctx, database, config.auth,);
      if (auth instanceof Response) { return auth; }
      const source = byId(ctx.params.provider,);
      if (!source) {
        return jsonError({ message: "unknown character source", status: HttpStatus.NotFound, },);
      }

      // NSFW is only requested when the caller both asked for it and passes
      // the gate; a disallowed caller silently searches SFW-scoped results.
      // An absent nsfw section fails closed (the gate itself requires one);
      // otherwise it reads only `config.nsfw`, hence the narrow-config cast.
      const gate = config.nsfw
        ? await canAccessNsfw(database, config as unknown as Config, auth.userId,)
        : { allowed: false, };

      const query: SourceSearchQuery = {
        q: ctx.query.q,
        page: ctx.query.page,
        pageSize: ctx.query.pageSize,
        nsfw: ctx.query.nsfw === true && gate.allowed,
        tags: tagList(ctx.query.tags,),
        excludeTags: tagList(ctx.query.excludeTags,),
        sort: ctx.query.sort,
      };

      try {
        return jsonResponse(await source.search(query,),);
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
        summary: "Search a character source",
        description:
          "Search a remote character source (e.g. Chub.ai). NSFW results require nsfw=true and passing the NSFW gate.",
        tags: ["Import",],
      },
    },)
    .post(`${prefix}/actors/import-remote`, async (ctx,) => {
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
      const source = byId(provider,);
      if (!source) {
        return jsonError({ message: "unknown character source", status: HttpStatus.NotFound, },);
      }

      const providerHost = source.hosts[0] ?? source.id;
      const owned = await database.selectFrom("actors",).select(["id", "settings",],)
        .where("user_id", "=", auth.userId,).execute();

      for (const row of owned) {
        const parsed = jsonParseOr<unknown>(row.settings ?? "{}", null,);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed,)) { continue; }
        const stored = (parsed as Record<string, unknown>).source;
        if (!stored || typeof stored !== "object" || Array.isArray(stored,)) { continue; }
        const s = stored as Record<string, unknown>;
        if (s.remoteId === remoteId && s.host === providerHost) {
          return jsonError({
            message: "character already imported from this source",
            status: HttpStatus.Conflict,
            data: { code: "already_imported", actorId: row.id, },
          },);
        }
      }

      let bytes: Buffer;
      try {
        bytes = await source.download(remoteId,);
      } catch (error) {
        return sourceErrorResponse(error,);
      }

      const lastSegment = remoteId.split("/",).filter(Boolean,).at(-1,) ?? remoteId;
      const provenance: ImportBytesProvenance = {
        host: providerHost,
        remoteId,
        url: source.id === "chub" ? `https://chub.ai/characters/${remoteId}` : remoteId,
        fetchedAt: new Date().toISOString(),
      };

      return await importFromBytes(bytes, `${lastSegment}.png`, database, auth.userId, uploadDir, provenance,);
    }, {
      body: ImportRemoteBody,
      response: {
        200: t.Any(),
        201: t.Any(),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        429: ErrorResponse,
        502: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Import a character from a remote source",
        description:
          "Download a character card from a configured remote source and import it, recording source provenance.",
        tags: ["Import",],
      },
    },);
}
