// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/url-import.ts
//
// Import a character card by URL: authenticate, require import.own, dedupe
// against already-imported source URLs, fetch through the SSRF-guarded
// url-fetch seam, then import via the shared bytes seam with provenance.

import { type Context, Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import { authenticate, } from "../../middleware/auth";
import { can, } from "../../users/permissions";
import { jsonParseOr, } from "../../utils";
import { ErrorResponse, ImportUrlBody, } from "../../validation/schemas";
import { HttpStatus, type HttpStatusCode, jsonError, } from "../http-utils";
import { importFromBytes, } from "./handle";
import type { ImportBytesProvenance, } from "./types";
import { fetchCardByUrl, validateImportUrl, } from "./url-fetch";

/** Auth fields injected by the global derive; kept out of Elysia inferred ctx. */
interface AuthContext {
  t?: TranslatorFn;
}
type Ctx = Context & AuthContext;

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

/** Map a url-fetch failure onto the public error surface. */
function fetchErrorResponse(error: unknown,): Response {
  const status = (error as { status?: number } | null)?.status;
  const message = error instanceof Error ? error.message : "failed to fetch card from URL";
  if (status === 400 || status === 413 || status === 415) {
    return jsonError({ message, status: status as HttpStatusCode, },);
  }

  return jsonError({ message, status: HttpStatus.BadGateway, },);
}

/** Sanitised import filename from the URL last pathname segment + ext. */
function filenameFor(url: URL, ext: string,): string {
  let segment = url.pathname.split("/",).filter(Boolean,).at(-1,) ?? "";
  try {
    segment = decodeURIComponent(segment,);
  } catch {
    // keep the raw segment; sanitisation below neutralises it
  }

  const stem = segment.replace(/\.[^.]*$/, "",).replace(/[^A-Za-z0-9._-]/g, "_",);
  return `${stem || "card"}.${ext}`;
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function urlImportRoutes(
  opts: {
    database: Kysely<DB>;
    config: { auth: AuthConfig; assets?: { uploadDir?: string } };
    fetchImpl?: typeof fetch;
  },
  prefix = "/api",
): Elysia {
  const { database, config, } = opts;
  const uploadDir = config.assets?.uploadDir;

  return new Elysia({ name: "import-url", },).post(`${prefix}/actors/import-url`, async (ctx,) => {
    const c = ctx as unknown as Ctx;
    const auth = await requireUser(ctx, database, config.auth,);
    if (auth instanceof Response) { return auth; }
    if (!can(auth.userRole, "import.own",)) {
      return jsonError({
        message: c.t?.("errors.forbidden",) ?? "Forbidden",
        status: HttpStatus.Forbidden,
      },);
    }

    let url: URL;
    try {
      url = validateImportUrl(ctx.body.url,);
    } catch (error) {
      return fetchErrorResponse(error,);
    }

    url.hash = "";
    const normalisedUrl = url.href;

    const owned = await database.selectFrom("actors",).select(["id", "settings",],)
      .where("user_id", "=", auth.userId,).execute();

    for (const row of owned) {
      const parsed = jsonParseOr<unknown>(row.settings ?? "{}", null,);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed,)) { continue; }
      const stored = (parsed as Record<string, unknown>).source;
      if (!stored || typeof stored !== "object" || Array.isArray(stored,)) { continue; }
      if ((stored as Record<string, unknown>).url === normalisedUrl) {
        return jsonError({
          message: "character already imported from this URL",
          status: HttpStatus.Conflict,
          data: { code: "already_imported", actorId: row.id, },
        },);
      }
    }

    let bytes: Buffer;
    let ext: string;
    try {
      ({ bytes, ext, } = await fetchCardByUrl(normalisedUrl, { fetchImpl: opts.fetchImpl, },));
    } catch (error) {
      return fetchErrorResponse(error,);
    }

    const provenance: ImportBytesProvenance = {
      host: url.hostname,
      remoteId: url.pathname,
      url: normalisedUrl,
      fetchedAt: new Date().toISOString(),
    };

    return await importFromBytes(bytes, filenameFor(url, ext,), database, auth.userId, uploadDir, provenance,);
  }, {
    body: ImportUrlBody,
    response: {
      200: t.Any(),
      201: t.Any(),
      400: ErrorResponse,
      401: ErrorResponse,
      403: ErrorResponse,
      404: ErrorResponse,
      409: ErrorResponse,
      413: ErrorResponse,
      415: ErrorResponse,
      502: ErrorResponse,
    },
    detail: {
      summary: "Import a character from a URL",
      description: "Download a character card from an https URL and import it, recording source provenance.",
      tags: ["Import",],
    },
  },);
}
