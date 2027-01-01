// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/auth/claim-solo — convert the active solo/demo user to a normal
 * credentialed account in place. Local-only (loopback peer) and only when an
 * active solo user exists. No session minted; no auth weakening.
 */
import type { Kysely, } from "kysely";
import { type ClaimSoloRole, claimSoloUser, } from "../../cli/claim-solo";
import { loadConfig, } from "../../config/load";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { TranslatorFn, } from "../../i18n/types";
import { getLogger, } from "../../logger";
import { createRateLimiter, type RateLimiter, } from "../../middleware/rate-limit";
import { HttpStatus, type HttpStatusCode, jsonError, } from "../http-utils";
import { errorResponse, rateLimitResponse, wantsJson, } from "./shared";

const CLAIM_SOLO_MAX_ATTEMPTS = 5;
const claimSoloLimiter: RateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: CLAIM_SOLO_MAX_ATTEMPTS, },);

export function createClaimSoloLimiter(): RateLimiter {
  return createRateLimiter({ windowMs: 60_000, maxRequests: CLAIM_SOLO_MAX_ATTEMPTS, },);
}

export function resetClaimSoloRateLimiter(): void {
  claimSoloLimiter.clear();
}

function isLoopbackIp(ip: string | null | undefined,): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1" || ip === "localhost";
}

async function readBody(request: Request,): Promise<Record<string, unknown> | null> {
  const contentType = request.headers.get("content-type",)?.toLowerCase() ?? "";
  try {
    if (contentType.includes("application/json",)) {
      const value: unknown = await request.json();
      return value && typeof value === "object" && !Array.isArray(value,) ? value as Record<string, unknown> : null;
    }

    if (
      contentType.includes("application/x-www-form-urlencoded",) || contentType.includes("multipart/form-data",)
    ) {
      const form = await request.formData();
      const out: Record<string, unknown> = {};
      for (const [key, value,] of form.entries()) {
        if (typeof value === "string") { out[key] = value; }
      }

      return out;
    }

    // Try JSON as a tolerant default for fetch clients.
    const value: unknown = await request.json();
    return value && typeof value === "object" && !Array.isArray(value,) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function claimFailure(
  request: Request,
  status: HttpStatusCode,
  messageKey: string,
  t: TranslatorFn | undefined,
  fallback: string,
): Response {
  if (wantsJson(request,)) {
    return jsonError({ message: messageKey, status, t, },);
  }

  if (request.headers.get("HX-Request",) === "true") {
    return errorResponse(request, status, messageKey, t, fallback,);
  }

  const message = t ? t(messageKey,) : fallback;
  return new Response(null, {
    status: 303,
    headers: { Location: `/views/claim-solo?error=${encodeURIComponent(message,)}`, },
  },);
}

export async function handleClaimSolo(
  request: Request,
  database: Kysely<DB>,
  config: Config,
  t?: TranslatorFn,
  peerIp?: string | null,
  limiter: RateLimiter = claimSoloLimiter,
): Promise<Response> {
  // Security gate and rate-limit bucket both key on the socket peer IP only.
  // XFF is not trusted here so it cannot split/evade rate-limit buckets.
  const rlKeyIp = peerIp ?? "unknown";
  const limit = limiter.consume(`ip:${rlKeyIp}`,);
  if (!limit.allowed) {
    if (wantsJson(request,)) {
      return rateLimitResponse({
        request,
        limit,
        t,
        fallbackMessage: "Too many attempts. Try again later.",
      },);
    }

    if (request.headers.get("HX-Request",) === "true") {
      return rateLimitResponse({
        request,
        limit,
        t,
        fallbackMessage: "Too many attempts. Try again later.",
      },);
    }

    const message = t ? t("errors.rateLimited",) : "Too many attempts. Try again later.";
    return new Response(null, {
      status: 303,
      headers: {
        Location: `/views/claim-solo?error=${encodeURIComponent(message,)}`,
        "Retry-After": String(limit.resetSec,),
      },
    },);
  }

  // Local-proof gate: only direct loopback callers may claim the bootstrap solo
  // account. Prevents remote unauthenticated account takeover on a fresh instance.
  if (!isLoopbackIp(peerIp ?? null,)) {
    return claimFailure(
      request,
      HttpStatus.Forbidden,
      "errors.forbidden",
      t,
      "Solo account claim is only allowed from localhost. Use the local CLI/TUI on the server machine.",
    );
  }

  const body = await readBody(request,);
  if (!body) {
    return claimFailure(request, HttpStatus.BadRequest, "errors.badRequest", t, "Bad request.",);
  }

  const username = typeof body["username"] === "string" ? body["username"] : undefined;
  const password = typeof body["password"] === "string" ? body["password"] : undefined;
  const displayName = typeof body["display_name"] === "string"
    ? body["display_name"]
    : (typeof body["displayName"] === "string" ? body["displayName"] : undefined);

  const role = (typeof body["role"] === "string" ? body["role"] : undefined) as ClaimSoloRole | undefined;
  const userId = typeof body["user_id"] === "string"
    ? body["user_id"]
    : (typeof body["userId"] === "string" ? body["userId"] : undefined);

  const dryRun = body["dry_run"] === true || body["dryRun"] === true;

  if (!username || !password) {
    return claimFailure(
      request,
      HttpStatus.BadRequest,
      "errors.missingField",
      t,
      "Username and password are required.",
    );
  }

  let demoUsername = config.auth.demoUsername;
  try {
    const loaded = await loadConfig(undefined, { skipInstanceEnv: true, skipFirstBootPromotion: true, },);
    demoUsername = loaded.auth.demoUsername || demoUsername;
  } catch {
    // Keep configured fallback; claimSoloUser will still resolve explicit candidates.
  }

  try {
    const result = await claimSoloUser(database, {
      username,
      password,
      displayName,
      role,
      demoUsername,
      userId,
      dryRun,
    },);

    getLogger().info("Solo user claimed via local web endpoint", {
      event: "cli.claim-solo.web",
      userId: result.userId,
      role: result.role,
      revokedSessions: result.revokedSessions,
      revokedApiKeys: result.revokedApiKeys,
      dryRun: result.dryRun,
      peerIp: peerIp ?? null,
    },);

    const payload = {
      ok: true,
      ...result,
      note: result.dryRun
        ? "Dry run; no changes written."
        : "DB sessions revoked; session-backed JWTs will be rejected on next auth; encrypted BYO provider keys preserved; sign in with the new password.",
    };

    if (wantsJson(request,)) { return Response.json(payload,); }
    return new Response(null, { status: 303, headers: { Location: "/views/login?claimed=1", }, },);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Claim failed.";
    const status = HttpStatus.BadRequest;
    // Don't leak internals; claimSoloUser messages are operator-facing.
    if (wantsJson(request,)) {
      return jsonError({ message, status, },);
    }

    if (request.headers.get("HX-Request",) === "true") {
      return errorResponse(request, status, "errors.badRequest", t, message,);
    }

    return new Response(null, {
      status: 303,
      headers: { Location: `/views/claim-solo?error=${encodeURIComponent(message,)}`, },
    },);
  }
}
