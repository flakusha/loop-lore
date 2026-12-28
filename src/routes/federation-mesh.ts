// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/federation-mesh.ts — mesh content-sharing routes.
//
// Receiver side: `/api/mesh-reserve` (capacity reservation + inbound
// content-key issuance over sealed wires) and `/api/mesh-deliver`
// (envelope decrypt, hash-verify, LWW store). Mounted by `federationRoutes`
// only when `config.federation.enabled`. No secrets leak: the content key
// travels only in the reserve response over a sealed wire.
import type { Elysia, } from "elysia";
import type { Config, } from "../config/schema";
import { getSmk, } from "../crypto/smk";
import type { Db, } from "../db";
import { createMeshClock, } from "../federation/clock";
import {
  type DeliveryVerdict,
  receiveDelivery,
} from "../federation/delivery";
import { createMeshEncryption, } from "../federation/encryption";
import { type ContentEnvelope, } from "../federation/envelope";
import { verifyMeshReserveProof, } from "../federation/mesh-proof";
import { isRelayNode, } from "../federation/peer-capabilities";
import { canonicalOrigin, } from "../federation/peer-fetch";
import { getOrCreateInboundKey, } from "../federation/peer-keys";
import {
  assertTrustedPeer,
  createInboundReservation,
  PeerCapacityError,
  PeerRequestError,
  UntrustedPeerError,
} from "../federation/sharing";
import { createLogger, } from "../logger";
import { ErrorResponse, SuccessResponse, } from "../validation/schemas";
import { mountMeshRetractApi, } from "./federation-mesh-retract";
import { ErrorCode, HttpStatus, internalError, jsonError, jsonResponse, } from "./http-utils";

const log = createLogger().child({ module: "federation-mesh", },);

export interface MeshRouteOpts {
  config: Config;
  database: Db;
}

/**
 * Inbound peer trust guard shared by every mesh receiver route: canonicalize
 * the claimed origin (400 when unusable), then require a trusted peer (403).
 * Returns the canonical origin to operate on, or the error response to send.
 * @param database
 * @param rawOrigin
 * @returns {Promise} canonical origin, or a 400/403 response.
 */
export async function authorizeMeshPeer(
  database: Db,
  rawOrigin: string,
): Promise<{ origin: string } | Response> {
  const origin = canonicalOrigin(rawOrigin,);
  if (origin === null) {
    return jsonError({
      message: "invalid envelope origin",
      status: HttpStatus.BadRequest,
      code: ErrorCode.BadRequest,
    },);
  }

  const trusted = await assertTrustedPeer(database, origin,);
  if (!trusted) {
    return jsonError({
      message: "untrusted peer",
      status: HttpStatus.Forbidden,
      code: ErrorCode.Forbidden,
    },);
  }

  return { origin, };
}

/**
 * Mount the mesh reserve/deliver routes on a federation app.
 * @param app Elysia app under construction.
 * @param opts Server config + database.
 * @returns {void}
 */
export function mountMeshApi(app: Elysia, opts: MeshRouteOpts,): void {
  const { config, } = opts;
  // Receiver-side mesh clock: adopts sender stamps (HLC receive rule) so
  // this instance's future sends order after everything it has seen.
  const meshClock = createMeshClock();

  app.post(
    "/api/mesh-reserve",
    async ({ body, },) => {
      // Operator decision (2026-12-06): a relay is a registry-only forwarder.
      // It keeps peer rows and never stores mesh content envelopes.
      if (isRelayNode(config,)) {
        return jsonError({
          message: "relay nodes do not store mesh content envelopes",
          status: HttpStatus.Forbidden,
          code: ErrorCode.Forbidden,
        },);
      }

      const secret = config.federation.meshPsk;
      if (!secret) {
        return jsonError({
          message: "mesh sharing not configured (MESH_PSK unset)",
          status: HttpStatus.ServiceUnavailable,
          code: ErrorCode.ServiceUnavailable,
        },);
      }

      const request = body as {
        senderOrigin?: unknown;
        contentHash?: unknown;
        sizeBytes?: unknown;
        contentType?: unknown;
        ttlMs?: unknown;
        proof?: unknown;
      } | null;

      if (
        !request || typeof request.senderOrigin !== "string" ||
        typeof request.contentHash !== "string" ||
        typeof request.sizeBytes !== "number"
      ) {
        return jsonError({
          message: "invalid reservation request",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      // PSK proof-of-possession before anything else: the PSK used to gate
      // only whether the endpoint was on, so any reachable client could
      // name a trusted origin and collect its inbound content key.
      // (BUG-mesh-reserve-issues-inbound-content-keys-without-authenticat)
      const proofOk = await verifyMeshReserveProof(secret, {
        senderOrigin: request.senderOrigin,
        contentHash: request.contentHash,
        sizeBytes: request.sizeBytes,
        contentType: typeof request.contentType === "string" ? request.contentType : undefined,
        ttlMs: typeof request.ttlMs === "number" ? request.ttlMs : undefined,
      }, request.proof,);

      if (!proofOk) {
        return jsonError({
          message: "missing or invalid mesh proof",
          status: HttpStatus.Unauthorized,
          code: ErrorCode.Unauthorized,
        },);
      }

      try {
        const reservationId = await createInboundReservation(opts.database, {
          senderOrigin: request.senderOrigin,
          contentHash: request.contentHash,
          sizeBytes: request.sizeBytes,
          contentType: typeof request.contentType === "string" ? request.contentType : undefined,
          ttlMs: typeof request.ttlMs === "number" ? request.ttlMs : undefined,
        },);

        // Hand the sender our inbound key for its origin (single-writer:
        // only the receiver mints these). Issued only over a sealed wire —
        // direct TLS or a TLS-terminating proxy — since the key travels in
        // the response body: over plaintext HTTP it would ride the same
        // wire as the ciphertexts it protects. Absent without an SMK or
        // on a plaintext wire — the sender then seals with the shared PSK.
        const wireSealed = Boolean(config.server.tls?.cert,) || config.server.trustProxy === true;
        const smk = getSmk();
        const contentKey = smk === null || !wireSealed
          ? undefined
          : await getOrCreateInboundKey(opts.database, smk, request.senderOrigin,);

        return jsonResponse(
          contentKey === undefined ? { reservationId, } : { reservationId, contentKey, },
        );
      } catch (error) {
        if (error instanceof UntrustedPeerError) {
          return jsonError({
            message: error.message,
            status: HttpStatus.Forbidden,
            code: ErrorCode.Forbidden,
          },);
        }

        if (error instanceof PeerCapacityError) {
          return jsonError({
            message: error.message,
            status: HttpStatus.Conflict,
            code: ErrorCode.Conflict,
          },);
        }

        if (error instanceof PeerRequestError) {
          return jsonError({
            message: error.message,
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        return internalError(log, "mesh reserve failed", error,);
      }
    },
    {
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        409: ErrorResponse,
        500: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Reserve inbound mesh capacity",
        description: "Trusted peers reserve bytes before pushing content. Federation opt-in.",
        tags: ["Federation",],
      },
    },
  );

  app.post(
    "/api/mesh-deliver",
    async ({ body, },) => {
      // Operator decision (2026-12-06): a relay is a registry-only forwarder.
      // It keeps peer rows and never stores mesh content envelopes.
      if (isRelayNode(config,)) {
        return jsonError({
          message: "relay nodes do not store mesh content envelopes",
          status: HttpStatus.Forbidden,
          code: ErrorCode.Forbidden,
        },);
      }

      const secret = config.federation.meshPsk;
      if (!secret) {
        return jsonError({
          message: "mesh delivery not configured (MESH_PSK unset)",
          status: HttpStatus.ServiceUnavailable,
          code: ErrorCode.ServiceUnavailable,
        },);
      }

      const request = body as {
        envelope?: Partial<ContentEnvelope> | null;
        reservationId?: unknown;
      } | null;

      const envelope = request?.envelope;
      if (
        !envelope || typeof envelope.id !== "string" || typeof envelope.origin !== "string" ||
        typeof envelope.clock !== "number" || !Number.isSafeInteger(envelope.clock,) ||
        envelope.clock <= 0 ||
        typeof envelope.type !== "string" ||
        typeof envelope.hash !== "string" || typeof envelope.size !== "number" ||
        !Number.isFinite(envelope.size,) ||
        typeof envelope.ciphertext !== "string"
      ) {
        return jsonError({
          message: "invalid content envelope",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      if (typeof request?.reservationId !== "string") {
        return jsonError({
          message: "reservationId is required",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      const reservationId = request.reservationId;

      const sender = await authorizeMeshPeer(opts.database, envelope.origin,);
      if (sender instanceof Response) { return sender; }

      const ciphers = await createMeshEncryption(secret,).receiverCiphers(
        opts.database,
        envelope.origin,
        getSmk(),
      );

      let verdict: DeliveryVerdict | null = null;
      for (const cipher of ciphers) {
        try {
          verdict = await receiveDelivery(
            opts.database,
            envelope as ContentEnvelope,
            cipher,
            { reservationId, },
          );

          break;
        } catch {
          // Try the next cipher (current → grace previous → PSK fallback).
        }
      }

      if (verdict === null) {
        return jsonError({
          message: "envelope failed integrity verification",
          status: HttpStatus.BadRequest,
          code: ErrorCode.BadRequest,
        },);
      }

      meshClock.observe(envelope.clock,);
      return jsonResponse({ verdict, },);
    },
    {
      response: {
        200: SuccessResponse,
        400: ErrorResponse,
        403: ErrorResponse,
        503: ErrorResponse,
      },
      detail: {
        summary: "Receive mesh content delivery",
        description: "Decrypts, verifies, and stores a pushed content envelope (LWW). Federation opt-in.",
        tags: ["Federation",],
      },
    },
  );

  mountMeshRetractApi(app, opts,);
}
