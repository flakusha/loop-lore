// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/federation/sharing.ts — receiver-side reservation lifecycle.
//
// Reservations live on the RECEIVING side: the sender requests capacity via
// `requestReservation` (POST /api/mesh-reserve, see ./fan-out), pushes the
// envelope (see ./delivery), and the receiver confirms on store. Capacity
// is per-peer (`capacity_bytes`, NULL = unlimited); dynamic quota
// negotiation stays a follow-up. Delivery lives in ./delivery, duplication
// targets in ./duplication, sender fan-out in ./fan-out.

import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import type { DB, } from "../db/schema";
import { canonicalOrigin, } from "./peer-fetch";

/** Reservation states (forward chain with release/expire exits). */
export const RESERVATION_STATES = [
  "reserved",
  "pushed",
  "confirmed",
  "released",
  "expired",
] as const;
/** Reservation state. */
export type ReservationState = (typeof RESERVATION_STATES)[number];

/** Legal forward transitions (release/expire handled separately). */
const NEXT_RESERVATION: Record<"reserved" | "pushed", ReservationState> = {
  "reserved": "pushed",
  "pushed": "confirmed",
};

/** Default reservation TTL (push must complete within this window). */
export const DEFAULT_RESERVATION_TTL_MS = 10 * 60 * 1_000;

/** Open (non-terminal) reservation states holding capacity.
 * Exported so the admin storage accessor computes held bytes against the SAME
 * set the sharing path releases against, rather than a second copy of it. */
export const OPEN_RESERVATION_STATES = ["reserved", "pushed",] as const;

/**
 * Bytes currently held by open reservations for one peer.
 * @param database
 * @param peerOrigin Canonical peer origin.
 * @returns {Promise<number>}
 */
export async function outstandingBytes(
  database: Kysely<DB>,
  peerOrigin: string,
): Promise<number> {
  const row = await database
    .selectFrom("mesh_reservations",)
    .select(sql<number>`coalesce(sum(size_bytes), 0)`.as("held",),)
    .where("peer_origin", "=", peerOrigin,)
    .where("state", "in", [...OPEN_RESERVATION_STATES,],)
    .executeTakeFirst();

  return row?.held ?? 0;
}

/**
 * Look up a peer by canonical origin and verify it is trusted.
 * @param database Receiver database handle.
 * @param origin Canonical peer origin.
 * @returns The peer row if trusted, null otherwise.
 */
export async function assertTrustedPeer(
  database: Kysely<DB>,
  origin: string,
): Promise<{ origin: string; state: string; capacity_bytes: number | null } | null> {
  const peer = await database
    .selectFrom("mesh_peers",)
    .select(["origin", "state", "capacity_bytes",],)
    .where("origin", "=", origin,)
    .executeTakeFirst();

  if (!peer || peer.state !== "trusted") { return null; }
  return peer;
}

/** Sender origin is unknown or not trusted by this receiver (403). */
export class UntrustedPeerError extends Error {
  /** @param origin Canonical peer origin that failed the trust check. */
  constructor(origin: string,) {
    super(`untrusted peer: ${origin}`,);
    this.name = "UntrustedPeerError";
  }
}

/** Sender's open reservations leave no room for this push (409). */
export class PeerCapacityError extends Error {
  /** @param origin Canonical peer origin whose capacity is exhausted. */
  constructor(origin: string,) {
    super(`peer capacity exhausted: ${origin}`,);
    this.name = "PeerCapacityError";
  }
}

/** Client-supplied reservation input was invalid (400). */
export class PeerRequestError extends Error {
  /** @param message Client-safe validation reason. */
  constructor(message: string,) {
    super(message,);
    this.name = "PeerRequestError";
  }
}

/**
 * Create an inbound reservation (receiver side). The sender peer must be
 * trusted, and the push must fit its remaining capacity.
 * @param database Receiver database handle.
 * @param input
 * @param input.senderOrigin
 * @param input.contentHash
 * @param input.sizeBytes
 * @param input.contentType
 * @param input.ttlMs
 * @param input.now
 * @returns Reservation id.
 * @throws On unknown/untrusted peer or exhausted capacity.
 */
export async function createInboundReservation(
  database: Kysely<DB>,
  input: {
    senderOrigin: string;
    contentHash: string;
    sizeBytes: number;
    contentType?: string;
    ttlMs?: number;
    now?: number;
  },
): Promise<string> {
  const origin = canonicalOrigin(input.senderOrigin,);
  if (origin === null) { throw new PeerRequestError(`invalid sender origin: ${input.senderOrigin}`,); }
  const peer = await assertTrustedPeer(database, origin,);

  if (!peer) { throw new UntrustedPeerError(origin,); }
  if (!Number.isFinite(input.sizeBytes,) || input.sizeBytes <= 0) {
    throw new PeerRequestError(`invalid size: ${input.sizeBytes}`,);
  }

  const capacity = peer.capacity_bytes;
  const now = input.now ?? Date.now();
  const id = crypto.randomUUID();
  const expiresAt = new Date(now + (input.ttlMs ?? DEFAULT_RESERVATION_TTL_MS),).toISOString();

  // Capacity read and insert share one transaction: a check-then-insert split
  // lets two concurrent reserves both observe the old total and overcommit.
  await database.transaction().execute(async (trx,) => {
    if (capacity !== null) {
      const held = await outstandingBytes(trx, origin,);
      if (held + input.sizeBytes > capacity) {
        throw new PeerCapacityError(origin,);
      }
    }

    await trx
      .insertInto("mesh_reservations",)
      .values({
        id,
        peer_origin: origin,
        content_hash: input.contentHash,
        size_bytes: input.sizeBytes,
        content_type: input.contentType ?? "blob",
        state: "reserved",
        expires_at: expiresAt,
      },)
      .execute();
  },);

  return id;
}

/**
 * Advance a reservation one forward step (reserved → pushed → confirmed).
 * When `bound` is supplied the reservation's origin/hash/size must match the
 * delivered envelope; the check and the state bump share one transaction.
 * @throws On unknown id, illegal transition, invalid or mismatched binding.
 */
export async function advanceReservation(
  database: Kysely<DB>,
  opts: {
    id: string;
    next: ReservationState;
    bound?: { origin: string; hash: string; size: number };
  },
): Promise<void> {
  const { id, next, bound, } = opts;
  const origin = bound === undefined ? null : canonicalOrigin(bound.origin,);
  if (bound !== undefined && origin === null) {
    throw new Error(`invalid bound origin: ${bound.origin}`,);
  }

  await database.transaction().execute(async (trx,) => {
    const row = await trx
      .selectFrom("mesh_reservations",)
      .select(["state", "peer_origin", "content_hash", "size_bytes",],)
      .where("id", "=", id,)
      .executeTakeFirst();

    if (!row) { throw new Error(`unknown reservation: ${id}`,); }
    const current = row.state as ReservationState;
    const legal = (current === "reserved" || current === "pushed") &&
      NEXT_RESERVATION[current] === next;

    if (!legal) {
      throw new Error(`illegal reservation transition: ${current} -> ${next}`,);
    }

    if (
      bound !== undefined &&
      (row.peer_origin !== origin || row.content_hash !== bound.hash ||
        row.size_bytes !== bound.size)
    ) {
      throw new Error(`reservation mismatch: ${id}`,);
    }

    await trx
      .updateTable("mesh_reservations",)
      .set({ state: next, },)
      .where("id", "=", id,)
      .execute();
  },);
}

/**
 * Release a reservation (sender abort or failed push). Terminal.
 * @param database
 * @param id
 * @throws {Error}
 * @throws {Error}
 * @returns {Promise<void>}
 */
export async function releaseReservation(
  database: Kysely<DB>,
  id: string,
): Promise<void> {
  const row = await database
    .selectFrom("mesh_reservations",)
    .select(["state",],)
    .where("id", "=", id,)
    .executeTakeFirst();

  if (!row) { throw new Error(`unknown reservation: ${id}`,); }
  const current = row.state as ReservationState;
  if (current === "confirmed" || current === "released" || current === "expired") {
    throw new Error(`reservation already terminal: ${current}`,);
  }

  // Conditional on the still-open state: a delivery may have confirmed the
  // reservation since the read above.
  const result = await database
    .updateTable("mesh_reservations",)
    .set({ state: "released", },)
    .where("id", "=", id,)
    .where("state", "in", [...OPEN_RESERVATION_STATES,],)
    .executeTakeFirst();

  if (Number(result.numUpdatedRows ?? 0,) === 0) {
    throw new Error(`reservation already terminal: ${id}`,);
  }
}

/**
 * Expire open reservations past their deadline. Idempotent.
 * @param database
 * @param now
 * @returns Expired count.
 */
export async function sweepExpiredReservations(
  database: Kysely<DB>,
  now: number = Date.now(),
): Promise<number> {
  const cutoff = new Date(now,).toISOString();
  const stale = await database
    .selectFrom("mesh_reservations",)
    .select(["id",],)
    .where("expires_at", "<", cutoff,)
    .where("state", "in", [...OPEN_RESERVATION_STATES,],)
    .execute();

  let expired = 0;
  for (const row of stale) {
    // Conditional on the still-open state: a delivery may have confirmed the
    // reservation between the select and this update.
    const result = await database
      .updateTable("mesh_reservations",)
      .set({ state: "expired", },)
      .where("id", "=", row.id,)
      .where("state", "in", [...OPEN_RESERVATION_STATES,],)
      .executeTakeFirst();

    expired += Number(result.numUpdatedRows ?? 0,);
  }

  return expired;
}
