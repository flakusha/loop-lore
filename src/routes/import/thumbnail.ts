// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/thumbnail.ts
//
// Authenticated thumbnail proxy for remote character sources: resolves a
// provider + remote id to the source's avatar URL, fetches it only from
// the source's pinned hosts (initial URL and every redirect hop), and
// serves sniffed PNG/JPEG/WebP bytes capped at 2 MB. Search results bind
// the proxy URL, never the upstream avatarUrl directly.

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { defaultCharacterSources, } from "../../characters/sources/registry";
import type { CharacterSource, } from "../../characters/sources/types";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { authenticate, } from "../../middleware/auth";
import { safeFetch, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import { HttpStatus, type HttpStatusCode, jsonError, } from "../http-utils";

/** Plugin options. `sources` defaults to the built-in Chub source. */
export interface ThumbnailRoutesOpts {
  database: Kysely<DB>;
  config: { auth: AuthConfig };
  sources?: CharacterSource[];
  fetchImpl?: typeof fetch;
}

const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308,],);
const UNSUPPORTED_MEDIA_TYPE = 415 as HttpStatusCode;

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

/** Read a streamed response body under a hard byte cap; null past the cap. */
async function readCapped(response: Response,): Promise<Buffer | null> {
  const declared = Number(response.headers?.get?.("content-length",),);
  if (Number.isFinite(declared,) && declared > MAX_THUMBNAIL_BYTES) { return null; }

  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null || typeof body.getReader !== "function") {
    const bytes = Buffer.from(await response.arrayBuffer(),);
    return bytes.byteLength > MAX_THUMBNAIL_BYTES ? null : bytes;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    total += value.byteLength;
    if (total > MAX_THUMBNAIL_BYTES) {
      await reader.cancel();
      return null;
    }

    chunks.push(value,);
  }

  return Buffer.concat(chunks.map((chunk,) => Buffer.from(chunk,)), total,);
}

/** Content type sniffed from magic bytes, or undefined for non-images. */
function sniffContentType(bytes: Buffer,): string | undefined {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  if (bytes.toString("ascii", 0, 4,) === "RIFF" && bytes.toString("ascii", 8, 12,) === "WEBP") {
    return "image/webp";
  }

  return undefined;
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function thumbnailRoutes(opts: ThumbnailRoutesOpts, prefix = "/api",): Elysia {
  const { database, config, fetchImpl, } = opts;
  const sources: CharacterSource[] = opts.sources ?? defaultCharacterSources();
  const byId = (id: string,): CharacterSource | undefined => sources.find((s,) => s.id === id);

  return new Elysia({ name: "import-thumbnail", },)
    .get(`${prefix}/character-sources/:provider/thumbnail/*`, async (ctx: any,) => {
      const auth = await requireUser(ctx, database, config.auth,);
      if (auth instanceof Response) { return auth; }

      const source = byId(ctx.params.provider,);
      if (!source) {
        return jsonError({ message: "unknown character source", status: HttpStatus.NotFound, },);
      }

      const wildcard = String(ctx.params["*"] ?? "",);
      let remoteId = wildcard;
      try {
        remoteId = decodeURIComponent(wildcard,);
      } catch {
        remoteId = wildcard;
      }

      let raw: string | undefined;
      try {
        raw = source.avatarUrl?.(remoteId,);
      } catch {
        raw = undefined;
      }

      if (!raw) {
        return jsonError({ message: "thumbnail not available", status: HttpStatus.NotFound, },);
      }

      let current: URL;
      try {
        current = new URL(raw,);
      } catch {
        return jsonError({ message: "thumbnail not available", status: HttpStatus.NotFound, },);
      }

      if (!source.hosts.includes(current.hostname,)) {
        return jsonError({ message: "thumbnail not available", status: HttpStatus.NotFound, },);
      }

      for (let hop = 0;; hop += 1) {
        const result = await safeFetch<Response>(current.toString(), {
          stream: true,
          handle401: false,
          fetchImpl,
          signal: AbortSignal.timeout(TIMEOUT_MS,),
        },);

        if (result.ok) {
          let bytes: Buffer | null;
          try {
            bytes = await readCapped(result.data,);
          } catch {
            return jsonError({
              message: "thumbnail fetch failed",
              status: HttpStatus.BadGateway,
            },);
          }

          if (bytes === null) {
            return jsonError({
              message: "thumbnail exceeds size limit",
              status: UNSUPPORTED_MEDIA_TYPE,
            },);
          }

          const contentType = sniffContentType(bytes,);
          if (!contentType) {
            return jsonError({
              message: "unsupported thumbnail media type",
              status: UNSUPPORTED_MEDIA_TYPE,
            },);
          }

          return new Response(new Uint8Array(bytes,), {
            headers: {
              "content-type": contentType,
              "cache-control": "public, max-age=86400",
              "content-length": String(bytes.length,),
            },
          },);
        }

        const location = result.headers?.get?.("location",);
        const isRedirect = result.status !== undefined && REDIRECT_STATUSES.has(result.status,);
        if (isRedirect && location && hop < MAX_REDIRECTS) {
          let next: URL;
          try {
            next = new URL(location, current,);
          } catch {
            return jsonError({
              message: "thumbnail fetch failed",
              status: HttpStatus.BadGateway,
            },);
          }

          if (!source.hosts.includes(next.hostname,)) {
            return jsonError({
              message: "thumbnail redirect outside source hosts",
              status: HttpStatus.BadGateway,
            },);
          }

          current = next;
          continue;
        }

        return jsonError({ message: "thumbnail fetch failed", status: HttpStatus.BadGateway, },);
      }
    }, {
      response: {
        200: t.Any(),
        401: ErrorResponse,
        404: ErrorResponse,
        415: ErrorResponse,
        502: ErrorResponse,
      },
      detail: {
        summary: "Proxy a character source thumbnail",
        description:
          "Fetch a remote character source avatar through the server, restricted to the source's pinned hosts, and return the sniffed image bytes.",
        tags: ["Import",],
      },
    },);
}
