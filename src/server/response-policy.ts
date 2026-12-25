// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared outgoing-response policy for the whole server.
 *
 * ONE instance is built per server start and used by BOTH the normal request
 * handler and the terminal WebSocket upgrade path, so an upgrade response
 * cannot bypass the response-header policy, the request id or the access log.
 */
import type { loadConfig, } from "../config/load";
import type { getDatabase, } from "../db/index";
import type { getLogger, } from "../logger";
import { DynamicResponsePolicy, ResponseHeaderPolicy, } from "../middleware";
import { createHandleResolver, type HandleResolver, } from "../middleware/handle-resolver";
import { scoreRequestSignals, } from "./request-heuristics";

/** Body-framing headers a protocol-switch (101) response must not carry. */
const FRAMING_HEADERS = new Set([
  "content-length",
  "content-type",
  "content-encoding",
  "transfer-encoding",
],);

/** The policy steps every outgoing response goes through. */
export interface ResponsePolicy {
  /** Stamp the request id, then apply the dynamic + header policies. */
  apply(request: Request, response: Response, requestId: string,): Promise<Response>;
  /** Headers a protocol-switch (101) response carries: policy headers + request id. */
  handshakeHeaders(request: Request, requestId: string,): Headers;
  /** Emit one access-log entry for a response. */
  log(request: Request, status: number, requestId: string, startMs: number,): void;
}

/**
 * Build the shared response policy.
 * @param config - Resolved config (supplies both policy config blocks).
 * @param logger - Logger for the dynamic-response policy + access log.
 * @param database - Optional. When provided, enables username resolution
 *   for the access log (cheap, cached).
 * @returns The policy instance shared by every response path.
 */
export function createResponsePolicy(
  config: ReturnType<typeof loadConfig>,
  logger: ReturnType<typeof getLogger>,
  database?: ReturnType<typeof getDatabase>,
): ResponsePolicy {
  const headerPolicy = new ResponseHeaderPolicy(config.headers, {
    trustProxy: config.server.trustProxy === true,
  },);

  const dynamicPolicy = new DynamicResponsePolicy(config.dynamicResponse, logger,);
  const handleResolver: HandleResolver | null = database ? createHandleResolver(database,) : null;

  return {
    async apply(request, response, requestId,) {
      response.headers.set("X-Request-Id", requestId,);
      const dynamic = await dynamicPolicy.apply({ request, response, },);
      return headerPolicy.apply({ request, response: dynamic, },);
    },
    handshakeHeaders(request, requestId,) {
      const headers = new Headers({ "X-Request-Id": requestId, },);
      // Same policy, same classification: a body-less probe response is
      // classified by the request path, so the handshake carries exactly the
      // headers the HTTP path would set.
      const decorated = headerPolicy.apply({ request, response: new Response(null,), },);
      for (const [name, value,] of decorated.headers) {
        if (FRAMING_HEADERS.has(name.toLowerCase(),)) { continue; }
        headers.set(name, value,);
      }

      return headers;
    },
    log(request, status, requestId, startMs,) {
      void logAccess({ logger, handleResolver, request, status, requestId, startMs, },).catch((err,) => {
        // Access logging is best-effort; never let its rejection (e.g. the
        // handle resolver's cache miss path) surface as an unhandled rejection.
        logger.warn("access log failed", { error: String(err,), },);
      },);
    },
  };
}

interface LogAccessOpts {
  logger: ReturnType<typeof getLogger>;
  handleResolver: HandleResolver | null;
  request: Request;
  status: number;
  requestId: string;
  startMs: number;
}

/**
 * Emit one access-log entry for a response.
 * @param opts
 */
async function logAccess(opts: LogAccessOpts,): Promise<void> {
  const { logger, handleResolver, request, status, requestId, startMs, } = opts;
  const url = new URL(request.url,);
  const userId = request.headers.get("x-user-id",);
  const handle = userId && handleResolver ? await handleResolver.resolve(userId,) : null;
  const durationMs = Math.round(performance.now() - startMs,);
  const severity = status >= 500 ? "error" : status >= 400 ? "warn" : "info";

  const heuristic = scoreRequestSignals(url.pathname, request.headers,);

  const entry = {
    module: "http",
    requestId,
    method: request.method,
    path: url.pathname,
    status,
    durationMs,
    userId,
    handle,
    ...(heuristic.signals.length === 0
      ? {}
      : { heuristic: { score: heuristic.score, signals: heuristic.signals, }, }),
  };

  try {
    switch (severity) {
      case "error":
        logger.error("http access", undefined, entry,);
        break;
      case "warn":
        logger.warn("http access", entry,);
        break;
      default:
        logger.info("http access", entry,);
    }
  } catch {
    // Logger may be torn down during shutdown — fall back silently.
  }
}
