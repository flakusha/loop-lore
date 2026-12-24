// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure in-memory mesh-room core (Phase-0 P0-i spike).
 *
 * ponytail: single-process ceiling — rooms live in this process only; upgrade
 * is Redis/pubsub fan-out plus an SFU (LiveKit) when mesh participant caps or
 * multi-instance hosting matter. No persistence, no presence expiry.
 */
export interface RoomMember {
  peerId: string;
  userId: string;
  /** Recording consent; defaults to false on join (never opt-out). */
  consented?: boolean;
}

/** Config slice the recording gate needs (structural subset of RemoteMediaConfig). */
export interface RecordingGateConfig {
  recording: string;
  consentAllParty: boolean;
}

/**
 * Recording is allowed only when recording mode is "consented", the room is
 * non-empty, and — when all-party consent is required — every member has
 * consented. Empty room never records (no members to consent).
 */
export function isRecordingAllowed(
  config: RecordingGateConfig,
  members: readonly { consented?: boolean }[],
): boolean {
  return (
    config.recording === "consented" &&
    members.length > 0 &&
    (!config.consentAllParty || members.every((m,) => m.consented === true))
  );
}

export type JoinError = "invalid_room" | "invalid_peer" | "duplicate_peer" | "room_full";
export type JoinResult =
  | { ok: true; members: RoomMember[] }
  | { ok: false; error: JoinError };
export type RouteError = "unknown_sender" | "unknown_recipient" | "invalid_recipient";
export type RouteResult<T,> =
  | { ok: true; to: RoomMember; payload: T }
  | { ok: false; error: RouteError };

const ROOM_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Room ids are chat-scoped strings (a chatId, optionally suffixed). */
export function isValidRoomId(roomId: string,): boolean {
  return ROOM_ID_RE.test(roomId,);
}

export class RoomRegistry {
  readonly #rooms = new Map<string, Map<string, RoomMember>>();
  readonly #maxParticipants: number;

  constructor(maxParticipants: number,) {
    this.#maxParticipants = maxParticipants;
  }

  join(roomId: string, member: RoomMember,): JoinResult {
    if (!isValidRoomId(roomId,)) { return { ok: false, error: "invalid_room", }; }
    if (!member.peerId || !member.userId) { return { ok: false, error: "invalid_peer", }; }
    let room = this.#rooms.get(roomId,);
    if (!room) {
      room = new Map();
      this.#rooms.set(roomId, room,);
    }

    if (room.has(member.peerId,)) { return { ok: false, error: "duplicate_peer", }; }
    if (room.size >= this.#maxParticipants) { return { ok: false, error: "room_full", }; }
    room.set(member.peerId, { ...member, consented: member.consented ?? false, },);
    return { ok: true, members: [...room.values(),], };
  }

  /** Returns true when a member was removed; empty rooms are dropped. */
  leave(roomId: string, peerId: string,): boolean {
    const room = this.#rooms.get(roomId,);
    if (!room || !room.delete(peerId,)) { return false; }
    if (room.size === 0) { this.#rooms.delete(roomId,); }
    return true;
  }

  /** Update one member's recording consent; false when peer unknown. */
  setConsent(roomId: string, peerId: string, granted: boolean,): boolean {
    const member = this.#rooms.get(roomId,)?.get(peerId,);
    if (!member) { return false; }
    member.consented = granted;
    return true;
  }

  members(roomId: string,): RoomMember[] {
    return [...(this.#rooms.get(roomId,)?.values() ?? []),];
  }

  hasRoom(roomId: string,): boolean {
    return this.#rooms.has(roomId,);
  }

  /** Peer-to-peer addressing: sender and recipient must both be in the room. */
  route<T,>(
    { roomId, fromPeerId, toPeerId, payload, }: { roomId: string; fromPeerId: string; toPeerId: string; payload: T },
  ): RouteResult<T> {
    if (!toPeerId || toPeerId === fromPeerId) { return { ok: false, error: "invalid_recipient", }; }
    const room = this.#rooms.get(roomId,);
    if (!room?.has(fromPeerId,)) { return { ok: false, error: "unknown_sender", }; }
    const to = room.get(toPeerId,);
    if (!to) { return { ok: false, error: "unknown_recipient", }; }
    return { ok: true, to: { ...to, }, payload, };
  }
}
