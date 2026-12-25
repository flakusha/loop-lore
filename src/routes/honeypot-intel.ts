// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Advisory mesh intel feed: bounded push + delta pull over the existing mesh
 * PSK and trusted-peer guard. No block decision, no auto-apply, no caller-
 * supplied authority — delists are scoped to the authenticated peer.
 *
 * Provenance limit: the shared mesh PSK authenticates the MESH, not an
 * individual member. A valid proof means "a trusted mesh member sent this",
 * never "this specific peer authored it". Per-peer attribution needs the
 * ed25519/RFC 9421 upgrade (S5) and is not claimed here.
 */
import type { Elysia, } from "elysia";
import { canonicalOrigin, } from "../federation/peer-fetch";
import {
  intelMaterial,
  intelPullMaterial,
  MAX_PER_PEER,
  parseIntelFeed,
  verifyIntelProof,
} from "../honeypot/intel";
import {
  countActiveForPeer,
  delistIntelForPeer,
  listActiveIntel,
  pruneExpiredIntel,
  recordIntel,
} from "../honeypot/intel-store";
import { getLogger, } from "../logger";
import { toDate, } from "../utils/date";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";
import { authorizeMeshPeer, type MeshRouteOpts, } from "./federation-mesh";
import { ErrorCode, HttpStatus, type HttpStatusCode, jsonError, jsonResponse, } from "./http-utils";

/** Kill switch: `HONEYPOT_MESH_INTEL=0` leaves the feed unmounted. */
export function meshIntelEnabled(env: NodeJS.ProcessEnv = process.env,): boolean {
  return env.HONEYPOT_MESH_INTEL !== "0";
}

/**
 * @param message
 * @param status
 * @param code
 * @returns JSON error response
 */
function error(message: string, status: HttpStatusCode, code: ErrorCode,): Response {
  return jsonError({ code, message, status, },);
}

/**
 * The one rejection body every pre-trust failure answers with. The reasons
 * (parse rules, proof state) are internal detail — an unauthenticated caller
 * must not learn them — so every 400 carries the same text.
 */
const REJECTED = "intel request rejected";

/** The 503 body: the feed is off, but not WHY (no env var names). */
const UNAVAILABLE = "intel feed unavailable";

/**
 * Record a rejection reason server-side. Never throws: the logger may be
 * uninitialised in unit tests.
 * @param reason - internal detail, kept out of the response body
 */
function logReject(reason: string,): void {
  try {
    getLogger().warn("mesh intel request rejected", { module: "honeypot", reason, },);
  } catch {
    // Logger may be uninitialised in unit tests.
  }
}

/**
 * @param action
 * @param indicator
 * @param origin
 */
function audit(action: string, indicator: string, origin: string,): void {
  try {
    getLogger().info("mesh intel advisory", {
      action,
      indicator,
      module: "honeypot",
      sourcePeer: origin,
    },);
  } catch {
    // Logger may be uninitialised in unit tests; the row is already stored.
  }
}

/**
 * Mount peer-authenticated intel push/pull on a federation app.
 * @param app Elysia app under construction.
 * @param opts config + database supplied by the federation mount.
 * @returns void
 */
export function mountMeshIntelApi(app: Elysia, opts: MeshRouteOpts,): void {
  const { config, database, } = opts;

  app.post("/api/mesh/intel/push", async ({ body, },) => {
    const parsed = parseIntelFeed(body,);
    if (!parsed.ok) {
      // The parse reason names internal validation rules — keep it server-side.
      logReject(parsed.error,);
      return error(REJECTED, HttpStatus.BadRequest, ErrorCode.BadRequest,);
    }

    const secret = config.federation.meshPsk;
    if (!secret) {
      return error(UNAVAILABLE, HttpStatus.ServiceUnavailable, ErrorCode.ServiceUnavailable,);
    }

    // Proof before the peer-trust lookup: the trust result must not be an
    // origin oracle for callers without the PSK (the proof covers origin).
    if (!await verifyIntelProof(secret, intelMaterial(parsed.feed,), parsed.proof,)) {
      return error(REJECTED, HttpStatus.BadRequest, ErrorCode.BadRequest,);
    }

    const authorized = await authorizeMeshPeer(database, parsed.feed.origin,);
    if (authorized instanceof Response) { return authorized; }
    const origin = authorized.origin;

    if (parsed.feed.records.some((record,) => record.sourcePeer !== origin)) {
      return error("source peer mismatch", HttpStatus.BadRequest, ErrorCode.BadRequest,);
    }

    // One transaction: prune is a write, so it takes the SQLite write lock
    // before the budget count. Concurrent pushes from one peer then cannot
    // both pass the cap check and insert past it.
    const result = await database.transaction().execute(async (trx,) => {
      const now = new Date();
      await pruneExpiredIntel(trx, now,);
      const active = await countActiveForPeer(trx, origin, now,);
      const reports = parsed.feed.records.filter((record,) => record.action === "report");
      if (active + reports.length > MAX_PER_PEER) {
        return { budgetExceeded: true as const, };
      }

      let accepted = 0;
      let delisted = 0;
      let duplicates = 0;
      for (const record of parsed.feed.records) {
        if (record.action === "delist") {
          delisted += await delistIntelForPeer(trx, record.indicator, origin,);
        } else if (await recordIntel(trx, record, now,)) {
          accepted += 1;
        } else {
          duplicates += 1;
        }

        audit(record.action, record.indicator, origin,);
      }

      return { accepted, budgetExceeded: false as const, delisted, duplicates, };
    },);

    if (result.budgetExceeded) {
      return error("peer intel budget exhausted", HttpStatus.TooManyRequests, ErrorCode.TooManyRequests,);
    }

    return jsonResponse({ accepted: result.accepted, delisted: result.delisted, duplicates: result.duplicates, },);
  }, {
    response: {
      200: SuccessResponse,
      400: ErrorResponse,
      403: ErrorResponse,
      429: ErrorResponse,
      503: ErrorResponse,
    },
  },);

  app.post("/api/mesh/intel/pull", async ({ body, },) => {
    const request = body as { origin?: unknown; proof?: unknown; since?: unknown } | null;
    if (
      !request || typeof request.origin !== "string" ||
      typeof request.proof !== "string" || request.proof.length !== 64 ||
      (request.since !== undefined && typeof request.since !== "string")
    ) { return error("invalid pull request", HttpStatus.BadRequest, ErrorCode.BadRequest,); }

    const origin = canonicalOrigin(request.origin,);
    if (origin === null) { return error("invalid envelope origin", HttpStatus.BadRequest, ErrorCode.BadRequest,); }

    const secret = config.federation.meshPsk;
    if (!secret) {
      return error(UNAVAILABLE, HttpStatus.ServiceUnavailable, ErrorCode.ServiceUnavailable,);
    }

    const since = typeof request.since === "string" ? toDate(request.since,) : undefined;
    if (since && Number.isNaN(since.getTime(),)) {
      return error("invalid cursor", HttpStatus.BadRequest, ErrorCode.BadRequest,);
    }

    // Proof before the peer-trust lookup: the trust result must not be an
    // origin oracle for callers without the PSK (the proof covers origin).
    if (
      !await verifyIntelProof(
        secret,
        intelPullMaterial(origin, since?.toISOString(),),
        request.proof,
      )
    ) { return error(REJECTED, HttpStatus.BadRequest, ErrorCode.BadRequest,); }

    const authorized = await authorizeMeshPeer(database, origin,);
    if (authorized instanceof Response) { return authorized; }

    const records = await listActiveIntel(database, { since, },);
    return jsonResponse({ cursor: new Date().toISOString(), records, },);
  }, {
    response: {
      200: SuccessResponse,
      400: ErrorResponse,
      403: ErrorResponse,
      503: ErrorResponse,
    },
  },);
}
