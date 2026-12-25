// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GIF search proxy — GET /api/gifs/search?q=&limit=.
 *
 * The provider key stays server-side (explicit opt, else
 * integrations.gifs.apiKey config, else TENOR_API_KEY env). An unconfigured
 * proxy answers 501 like the image-generation route does. The browser only
 * sees normalized results. Upstream 429s pass through as 429 so the picker can show a
 * rate-limit toast instead of a generic failure.
 *
 * Owner wiring (not this file):
 *   import { gifSearchRoutes, } from "../routes/gifs/search";
 *   app.use(gifSearchRoutes(handleOpts,),);
 */
import { Elysia, t, } from "elysia";
import { safeResponseJson, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import type { HandlerOpts, } from "../chat-membership/types";
import { jsonError, jsonResponse, requireUserId, } from "../http-utils";

/** Route opts — fetchImpl and tenorApiKey are test seams. */
export interface GifSearchOpts extends HandlerOpts {
  fetchImpl?: typeof fetch;
  tenorApiKey?: string;
}

/** Normalized picker result (mirrors the frontend GifResult). */
export interface GifSearchResult {
  id: string;
  title: string;
  url: string;
  previewUrl: string;
  width: number;
  height: number;
}

const GifSearchQuery = t.Object({
  q: t.String({ minLength: 1, maxLength: 200, },),
  limit: t.Optional(t.Numeric({ minimum: 1, maximum: 25, default: 12, },),),
},);

interface TenorMediaFormat {
  url: string;
  dims?: number[];
}

interface TenorResult {
  id: string | number;
  title?: string;
  media_formats?: Record<string, TenorMediaFormat | undefined>;
}

interface TenorSearchBody {
  results?: TenorResult[];
}

/**
 * Validate the Tenor fields the normalizer actually reads before trusting them.
 * @param value - raw upstream JSON.
 * @returns true when the payload has the expected shape.
 */
function isTenorSearchBody(value: unknown,): value is TenorSearchBody {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return false; }
  const { results, } = value as Record<string, unknown>;
  if (results === undefined) { return true; }
  if (!Array.isArray(results,)) { return false; }
  return results.every((item: unknown,) => {
    if (typeof item !== "object" || item === null || Array.isArray(item,)) { return false; }
    const { id, title, media_formats, } = item as Record<string, unknown>;
    if (typeof id !== "string" && typeof id !== "number") { return false; }
    if (title !== undefined && typeof title !== "string") { return false; }
    if (media_formats === undefined) { return true; }
    if (typeof media_formats !== "object" || media_formats === null || Array.isArray(media_formats,)) {
      return false;
    }

    const formats = media_formats as Record<string, unknown>;
    for (const key of ["gif", "tinygif",] as const) {
      const format = formats[key];
      if (format === undefined) { continue; }
      if (typeof format !== "object" || format === null || Array.isArray(format,)) { return false; }
      const { url, dims, } = format as Record<string, unknown>;
      if (url !== undefined && typeof url !== "string") { return false; }
      if (dims !== undefined && (!Array.isArray(dims,) || !dims.every((d: unknown,) => typeof d === "number"))) {
        return false;
      }
    }

    return true;
  },);
}

/**
 * Resolve the Tenor key: explicit opt first, then the integrations config
 * (integrations.gifs.apiKey), then the environment.
 * @param opts - Route opts carrying the optional explicit key and app config.
 * @returns The key, or null when GIF search is unconfigured.
 */
export function resolveTenorKey(opts: GifSearchOpts,): string | null {
  const explicit = opts.tenorApiKey?.trim();
  if (explicit) {
    return explicit;
  }

  const configKey = opts.config.integrations?.gifs?.apiKey?.trim();
  if (configKey) {
    return configKey;
  }

  const envKey = process.env.TENOR_API_KEY?.trim();
  return envKey ? envKey : null;
}

/**
 * Normalize a Tenor v2 search payload to picker results.
 * @param body - Upstream Tenor search payload.
 * @param limit - Max results to return.
 * @returns {GifSearchResult[]}
 */
export function normalizeGifResults(body: TenorSearchBody, limit: number,): GifSearchResult[] {
  const results = Array.isArray(body.results,) ? body.results : [];
  const out: GifSearchResult[] = [];
  for (const item of results) {
    if (out.length >= limit) {
      break;
    }

    const full = item.media_formats?.gif;
    if (!full?.url) {
      continue;
    }

    const tiny = item.media_formats?.tinygif;
    const dims = Array.isArray(full.dims,) ? full.dims : [];
    out.push({
      id: String(item.id,),
      title: item.title ?? "",
      url: full.url,
      previewUrl: tiny?.url ?? full.url,
      width: dims[0] ?? 0,
      height: dims[1] ?? 0,
    },);
  }

  return out;
}

/**
 * @param opts - Handler opts (database/config) plus test seams.
 * @param prefix - API prefix, defaults to /api.
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { gifs: { search: { get: { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function gifSearchRoutes(opts: GifSearchOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "gifs-search", },).get(
      `${prefix}/gifs/search`,
      async (ctx: unknown,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") {
          return userId;
        }

        const key = resolveTenorKey(opts,);
        if (!key) {
          return jsonError({
            message: "GIF search is not configured. Set integrations.gifs.apiKey (or TENOR_API_KEY).",
            status: 501,
          },);
        }

        const query = (ctx as { query: { q: string; limit?: number } }).query;
        const q = query.q.trim();
        if (!q) {
          return jsonError({ message: "Missing required query param: q", status: 400, },);
        }

        const limit = query.limit ?? 12;
        const upstream = new URL("https://tenor.googleapis.com/v2/search",);
        upstream.searchParams.set("q", q,);
        upstream.searchParams.set("key", key,);
        upstream.searchParams.set("limit", String(limit,),);
        upstream.searchParams.set("media_filter", "gif",);
        let res: Response;
        try {
          res = await (opts.fetchImpl ?? fetch)(upstream.toString(),);
        } catch {
          return jsonError({ message: "GIF provider unreachable", status: 502, },);
        }

        if (res.status === 429) {
          return jsonError({
            message: "GIF provider rate limit exceeded, try again shortly",
            status: 429,
          },);
        }

        if (!res.ok) {
          return jsonError({ message: "GIF search failed", status: 502, },);
        }

        const raw: unknown = await safeResponseJson(res,);
        if (!isTenorSearchBody(raw,)) {
          return jsonError({ message: "GIF search failed", status: 502, },);
        }

        return jsonResponse({ data: normalizeGifResults(raw, limit,), },);
      },
      {
        query: GifSearchQuery,
        response: {
          200: t.Any(),
          400: ErrorResponse,
          401: ErrorResponse,
          422: ErrorResponse,
          429: ErrorResponse,
          501: ErrorResponse,
          502: ErrorResponse,
        },
      },
    )
  );
}
