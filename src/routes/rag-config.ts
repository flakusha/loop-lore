// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG query configuration HTTP surface extracted from rag.ts: GET /rag/config.
 */
import { ErrorResponse, RagConfigResponse, } from "../validation/schemas";
import { jsonResponse, requireUserId, } from "./http-utils";
import {
  DEFAULT_ROUTE_TOP_K,
  MAX_ROUTE_TOP_K,
  QUERY_LIMIT_MAX_REQUESTS,
  QUERY_LIMIT_WINDOW_MS,
} from "./rag-query";

import { Elysia, } from "elysia";

/**
 * Build the RAG configuration HTTP route.
 * @param prefix - route prefix (default `/api`)
 * @returns Elysia plugin with the config endpoint
 */
export function ragConfigRoutes(prefix = "/api",) {
  return new Elysia({ name: "rag-config", },)
    .get(`${prefix}/rag/config`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }

      return jsonResponse({
        topK: { default: DEFAULT_ROUTE_TOP_K, max: MAX_ROUTE_TOP_K, },
        queryRateLimit: { windowMs: QUERY_LIMIT_WINDOW_MS, maxRequests: QUERY_LIMIT_MAX_REQUESTS, },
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
