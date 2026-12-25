// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/federation/fan-out.ts — sender replication to duplication targets.
//
// Per target: reserve capacity, seal (with the receiver's inbound key when
// issued, else the mesh PSK), push. Targets are independent — one target's
// failure never blocks the others. Targets whose coordinator-known
// capacity cannot fit the payload are skipped before any network attempt.
// Reservations left open by a failed push expire via the sweep; there is
// no sender-side release route.

import type { Kysely, } from "kysely";
import type { DuplicationPolicy, } from "../config/schema";
import type { DB, } from "../db/schema";
import { authorizeChatExport, ChatClearanceError, } from "./clearance";
import { pushEnvelope, } from "./delivery";
import {
  type FanOutSkip,
  selectDuplicationTargets,
  selectTargetsWithCapacity,
} from "./duplication";
import { type MeshEncryptionProvider, } from "./encryption";
import { type ContentEnvelope, sealContent, } from "./envelope";
import { meshReserveProof, } from "./mesh-proof";
import { markOutboxDone, queueOutboxRetry, } from "./outbox";
import { type PeerPost, } from "./peer-fetch";
import { DEFAULT_RESERVATION_TTL_MS, } from "./sharing";

interface FanOutContentBase {
  /** Stable content id (shared across retries/duplicates). */
  id: string;
  /** Plaintext payload. */
  content: Uint8Array | string;
  /** Content type label. */
  contentType?: string;
  /** World id for per-world duplication overrides. */
  worldId?: string;
  /** Sender wall-clock ms (defaults to now). */
  clock?: number;
}

/**
 * Content to replicate to duplication targets. Chat-derived content must
 * identify its chat; non-chat blobs take the explicit ungated path.
 */
export type FanOutContent =
  & FanOutContentBase
  & (
    | { kind: "chat"; chatId: string }
    | { kind: "blob"; chatId?: never }
  );

/** One target that did not receive the content. */
export interface FanOutFailure {
  /** Target origin. */
  origin: string;
  /** Reserve, seal, or push error message. */
  error: string;
}

/** Per-target outcome of one fan-out pass. */
export interface FanOutResult {
  /** Targets attempted (trusted, policy-selected, capacity-fitting, self excluded). */
  targets: string[];
  /** Targets that stored the content. */
  stored: string[];
  /** Targets that already held newer content. */
  stale: string[];
  /** Targets that failed at any step. */
  failed: FanOutFailure[];
  /** Targets skipped before any network attempt (known capacity too small). */
  skipped: FanOutSkip[];
}

/**
 * Granted reservation: capacity id plus the receiver's inbound content key
 * for this sender (absent when the receiver runs PSK-only without an SMK).
 */
export interface GrantedReservation {
  /** Receiver-side reservation id. */
  reservationId: string;
  /** Base64 inbound key to seal with (via `pskCipher`). Omitted on PSK fallback. */
  contentKey?: string;
}

/** Optional fan-out wiring (mesh PSK for reserve proof signing). */
interface FanOutOpts {
  /** Shared mesh PSK; when set, reserve bodies carry an HMAC proof. */
  meshPsk?: string;
}

/**
 * Request capacity on a receiving peer (sender side). The response carries
 * the receiver's inbound content key for this sender — seal the push with
 * it instead of the mesh PSK whenever present. When the mesh PSK is wired
 * the body carries an HMAC-SHA256 proof over the canonical reservation
 * fields; receivers reject unsigned reserves.
 * @param post Transport POST.
 * @param origin Receiver origin.
 * @param request Reservation request.
 * @param request.senderOrigin
 * @param request.contentHash
 * @param request.sizeBytes
 * @param request.contentType
 * @param request.ttlMs
 * @param opts Sender options ({@link FanOutOpts}).
 * @returns Reservation id plus optional inbound content key.
 * @throws When the peer refuses or is unreachable.
 */
export async function requestReservation(
  post: PeerPost,
  origin: string,
  request: {
    senderOrigin: string;
    contentHash: string;
    sizeBytes: number;
    contentType?: string;
    ttlMs?: number;
  },
  opts?: FanOutOpts,
): Promise<GrantedReservation> {
  const reserveBody = {
    senderOrigin: request.senderOrigin,
    contentHash: request.contentHash,
    sizeBytes: request.sizeBytes,
    contentType: request.contentType ?? "blob",
    ttlMs: request.ttlMs ?? DEFAULT_RESERVATION_TTL_MS,
  };

  const payload = opts?.meshPsk
    ? { ...reserveBody, proof: await meshReserveProof(opts.meshPsk, reserveBody,), }
    : reserveBody;

  const response = await post(`${origin}/api/mesh-reserve`, payload,);

  const body = (response.body ?? null) as { reservationId?: unknown; contentKey?: unknown } | null;
  const reservationId = body?.reservationId;
  if (!response.ok || typeof reservationId !== "string") {
    throw new Error(`reservation refused by ${origin} (status ${response.status})`,);
  }

  const contentKey = body?.contentKey;
  return {
    reservationId,
    ...(typeof contentKey === "string" ? { contentKey, } : {}),
  };
}

/**
 * Replicate content to every duplication target: reserve, seal (with the
 * receiver's inbound key when issued, else the mesh PSK), push.
 * @param database Sender database handle (peer registry + policy read).
 * @param post Transport POST (bind peer TLS trust before passing).
 * @param senderOrigin This instance's canonical origin.
 * @param policy Configured duplication policy.
 * @param encryption Cipher selection (probe seal + per-target content keys).
 * @param content Payload to replicate.
 * @param opts Sender options ({@link FanOutOpts}).
 * @returns {Promise<FanOutResult>}
 */
export async function fanOutContent(
  database: Kysely<DB>,
  post: PeerPost,
  senderOrigin: string,
  policy: DuplicationPolicy,
  encryption: MeshEncryptionProvider,
  content: FanOutContent,
  opts?: FanOutOpts,
): Promise<FanOutResult> {
  const type = content.contentType ?? "blob";
  const clock = content.clock ?? Date.now();
  // Probe seal for hash/size (hash covers plaintext, key-independent).
  const probe = await sealContent({
    id: content.id,
    origin: senderOrigin,
    clock,
    type,
    content: content.content,
    cipher: encryption.psk,
  },);

  const candidates = await selectDuplicationTargets(database, policy, senderOrigin, content.worldId,);
  const fit = await selectTargetsWithCapacity(database, candidates, probe.size,);
  const settled = await Promise.allSettled(fit.targets.map(async (target,) => {
    const kind: unknown = content.kind;
    if (kind !== "chat" && kind !== "blob") {
      throw new Error("content clearance denied: kind-invalid",);
    }

    const markers: { contentType?: unknown; chatId?: unknown; chatDerived?: unknown } = content;
    if (
      content.kind === "blob" &&
      (markers.contentType === "chat" || markers.chatId !== undefined || markers.chatDerived === true)
    ) {
      throw new Error("content clearance denied: blob-chat-markers",);
    }

    // Chat consent is checked per target before any reservation or push.
    // Only an explicit blob bypasses chat clearance.
    const chatId: unknown = content.kind === "chat" && "chatId" in content ? content.chatId : undefined;
    if (content.kind === "chat") {
      if (typeof chatId !== "string" || chatId.length === 0) {
        throw new Error("content clearance denied: chat-missing",);
      }

      try {
        await authorizeChatExport(database, { chatId, peerOrigin: target, },);
      } catch (error) {
        const reason = error instanceof ChatClearanceError ? error.reason : "gate-error";
        throw new Error(`content clearance denied: ${reason}`, { cause: error, },);
      }
    }

    let envelope: ContentEnvelope = probe;
    try {
      const granted = await requestReservation(post, target, {
        senderOrigin,
        contentHash: probe.hash,
        sizeBytes: probe.size,
        contentType: type,
      }, opts,);

      const cipher = encryption.contentCipher(granted.contentKey,);
      envelope = await sealContent({
        id: content.id,
        origin: senderOrigin,
        clock,
        type,
        content: content.content,
        cipher,
      },);

      // TOCTOU close: re-check consent immediately before push; a revoke in
      // the reserve->push window must not export once.
      if (content.kind === "chat") {
        if (typeof chatId !== "string" || chatId.length === 0) {
          throw new Error("content clearance denied: chat-missing",);
        }

        try {
          await authorizeChatExport(database, { chatId, peerOrigin: target, },);
        } catch (error) {
          const reason = error instanceof ChatClearanceError ? error.reason : "gate-error";
          throw new Error(`content clearance denied: ${reason}`, { cause: error, },);
        }
      }

      const verdict = await pushEnvelope(post, target, envelope, granted.reservationId,);
      await markOutboxDone(database, target, content.id,);
      return { target, verdict, };
    } catch (error) {
      const isClearanceDenial = error instanceof Error && error.message.includes("content clearance denied",);
      // Queue a retry for ANY failure after the clearance gate — reserve,
      // seal, or push. Use the probe envelope when sealing failed (the
      // drain re-seals on every attempt anyway). The clearance-denied path
      // above is NOT queued: a consent denial is not retryable.

      const retryEnvelope = envelope ?? probe;

      if (!isClearanceDenial) {
        try {
          await queueOutboxRetry(database, {
            targetOrigin: target,
            contentId: content.id,
            envelope: retryEnvelope,
            chatId: typeof chatId === "string" ? chatId : undefined,
          },);
        } catch {
          // Outbox queueing failed — the original error is more important
        }
      }

      throw error;
    }
  },),);

  const result: FanOutResult = { targets: fit.targets, stored: [], stale: [], failed: [], skipped: fit.skipped, };
  for (const [index, outcome,] of settled.entries()) {
    const target = fit.targets[index]!;
    if (outcome.status === "fulfilled") {
      result[outcome.value.verdict === "stored" ? "stored" : "stale"].push(target,);
    } else {
      const error = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason,);
      result.failed.push({ origin: target, error, },);
    }
  }

  return result;
}
