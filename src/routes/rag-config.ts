// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG query configuration HTTP surface extracted from rag.ts: GET /rag/config.
 */
import { type ResolvedRagConfig, resolveRagConfig, } from "../config/sections/rag";
import { ErrorResponse, RagConfigResponse, } from "../validation/schemas";
import { jsonResponse, requireUserId, } from "./http-utils";
import {
  MAX_ROUTE_TOP_K,
  QUERY_LIMIT_WINDOW_MS,
} from "./rag-query";

import { Elysia, } from "elysia";

/**
 * Build the RAG configuration HTTP route.
 * @param prefix - route prefix (default `/api`)
 * @param limiter - active query limiter limits, when injected
 * @returns Elysia plugin with the config endpoint
 */
export function ragConfigRoutes(
  rag: ResolvedRagConfig = resolveRagConfig(undefined,),
  prefix = "/api",
  limiter?: { maxRequests: number; windowMs: number },
) {
  return new Elysia({ name: "rag-config", },)
    .get(`${prefix}/rag/config`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      return jsonResponse({
        topK: { default: rag.topK, max: MAX_ROUTE_TOP_K, },
        queryRateLimit: {
          windowMs: limiter?.windowMs ?? QUERY_LIMIT_WINDOW_MS,
          maxRequests: limiter?.maxRequests ?? rag.queryPerMin,
        },
      },);
    }, {
      response: { 200: RagConfigResponse, 401: ErrorResponse, },
      detail: {
        summary: "Get RAG query configuration",
        description:
          "Surface metadata for the RAG query endpoints (defaults and rate-limit budget). No secrets, no per-user state.",
        tags: ["RAG",],
      },
    },);
}
