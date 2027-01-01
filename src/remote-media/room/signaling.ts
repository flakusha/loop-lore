// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 360

/**
 * Mesh-room signaling gateway + ICE config endpoint (Phase-0 P0-i).
 *
 * Follows the terminal-ws shape (`src/server/terminal-ws.ts`): Bun.serve
 * websocket handler + `server.upgrade` gate called from fetch BEFORE the
 * normal pipeline; authenticate + same-origin check before upgrade; feature
 * off is indistinguishable from a missing route (404).
 *
 * Mount (wired in `src/server/start.ts` via `createRequestHandler`'s room
 * param + the combined websocket handler in `src/server/combined-ws.ts`):
 *   GET /api/v1/remote-media/room?roomId=<chatId>   (WS upgrade, ROOM_WS_PATH)
 *   GET /api/v1/remote-media/ice                     (JSON, ROOM_ICE_PATH)
 *
 * Protocol (tiny JSON):
 *   client -> server: {type:"offer"|"answer", to, sdp}
 *                     {type:"ice", to, candidate}
 *                     {type:"leave"}
 *   server -> client: {type:"peers", self, peers:[{peerId,userId}]}
 *                     {type:"peer-joined", peerId, userId}
 *                     {type:"peer-left", peerId}
 *                     {type:"offer"|"answer", from, sdp} / {type:"ice", from, candidate}
 *                     {type:"error", message}
 * `from`/`self` are always server-injected; client-supplied values ignored.
 */
import type { Kysely, } from "kysely";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { Logger, } from "../../logger";
import { authenticate, } from "../../middleware/auth/authenticate";
import type { RequestContext, } from "../../middleware/types";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import { type IceServer, type RemoteMediaConfig, toIceServers, } from "../config";
import { type EphemeralTurnCredentials, mintEphemeralTurnCredentials, } from "../turn-creds";
import { isRecordingAllowed, isValidRoomId, type RoomMember, RoomRegistry, } from "./room-core";

/** Data attached at upgrade. */
export interface RoomSocketData {
  roomId: string;
  peerId: string;
  userId: string;
}

export interface RoomGatewayDeps {
  config: RemoteMediaConfig;
  database: Kysely<DB>;
  authConfig: AuthConfig;
  logger?: Logger;
  /** Extra allowed Origins beyond same-origin (terminal-ws parity). */
  allowedOrigins?: string[];
  /** Override session resolution (tests inject a synthetic context). */
  authenticateRequest?: typeof authenticate;
  /** Override peer-id minting (tests). */
  peerIdFactory?: () => string;
  /**
   * Chat-access gate (roomId IS the chatId). Absent checker fails closed:
   * joins are denied. Wrap `checkChatAccess(db, chatId, userId, role).ok`.
   */
  canJoinChat?: (userId: string, roomId: string,) => Promise<boolean> | boolean;
}

export type ClientSignalMessage =
  | { type: "offer" | "answer"; to: string; sdp: string }
  | { type: "ice"; to: string; candidate: unknown }
  | { type: "leave" }
  | { type: "consent"; granted: boolean }
  | { type: "record-start" };

export type ServerSignalMessage =
  | { type: "peers"; self: string; peers: RoomMember[] }
  | { type: "peer-joined"; peerId: string; userId: string }
  | { type: "peer-left"; peerId: string }
  | { type: "offer" | "answer"; from: string; sdp: string }
  | { type: "ice"; from: string; candidate: unknown }
  | { type: "consent"; peerId: string; granted: boolean }
  | { type: "recording-state"; allowed: boolean }
  | { type: "error"; message: string };

const MAX_SIGNAL_BYTES = 64 * 1024;

function textResponse(status: number, body: string,): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", }, },);
}

function jsonResponse(status: number, body: unknown,): Response {
  return Response.json(body, { status, },);
}

/** Parse one client frame; null = invalid (caller replies/silently drops). */
export function parseClientSignalMessage(raw: string,): ClientSignalMessage | null {
  if (raw.length > MAX_SIGNAL_BYTES) { return null; }
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok) { return null; }
  const value = parsed.value;

  if (typeof value !== "object" || value === null) { return null; }
  const m = value as Record<string, unknown>;
  if (m.type === "leave") { return { type: "leave", }; }
  if (m.type === "record-start") { return { type: "record-start", }; }
  if (m.type === "consent") {
    return typeof m.granted === "boolean" ? { type: "consent", granted: m.granted, } : null;
  }

  if (typeof m.to !== "string" || m.to.length === 0) { return null; }
  if (m.type === "offer" || m.type === "answer") {
    return typeof m.sdp === "string" && m.sdp.length > 0
      ? { type: m.type, to: m.to, sdp: m.sdp, }
      : null;
  }

  if (m.type === "ice") {
    return "candidate" in m ? { type: "ice", to: m.to, candidate: m.candidate, } : null;
  }

  return null;
}

/** Mesh gate: everything room-related is off unless explicitly mesh-enabled. */
export function isMeshRoomEnabled(config: RemoteMediaConfig,): boolean {
  return config.enabled && config.provider === "mesh";
}

export const ROOM_WS_PATH = "/api/v1/remote-media/room";
export const ROOM_ICE_PATH = "/api/v1/remote-media/ice";

/** True when the request targets the room WS route. */
export function isRoomUpgradeRequest(request: Request,): boolean {
  return new URL(request.url,).pathname === ROOM_WS_PATH;
}

/** True when the request targets the ICE config route. */
export function isRoomIceRequest(request: Request,): boolean {
  return request.method === "GET" && new URL(request.url,).pathname === ROOM_ICE_PATH;
}

/** Return shape of {@link createRoomGateway} (named at the owning module). */
export type RoomGateway = ReturnType<typeof createRoomGateway>;

export function createRoomGateway(deps: RoomGatewayDeps,): {
  websocket: Bun.WebSocketHandler<RoomSocketData>;
  handleRoomUpgrade: (
    request: Request,
    server: Bun.Server<RoomSocketData>,
    headers: Headers,
  ) => Promise<Response | undefined>;
  handleRoomIce: (request: Request,) => Promise<Response>;
  registry: RoomRegistry;
} {
  const registry = new RoomRegistry(deps.config.maxParticipants,);
  const sockets = new Map<string, Bun.ServerWebSocket<RoomSocketData>>();
  const key = (roomId: string, peerId: string,): string => `${roomId}\u0000${peerId}`;
  const authenticateRequest = deps.authenticateRequest ?? authenticate;
  const peerIdFactory = deps.peerIdFactory ?? ((): string => crypto.randomUUID());
  const log = deps.logger?.child({ module: "remote-media-room", },);
  // ponytail: audit via structured logger only (no DB row until persistence lane);
  // fields are ids/flags only — never credentials or SDP.
  const audit = (action: string, fields: Record<string, unknown>,): void => {
    log?.info(`remote-media ${action}`, fields,);
  };

  const send = (ws: Bun.ServerWebSocket<RoomSocketData>, msg: ServerSignalMessage,): void => {
    if (ws.readyState !== 1) { return; }
    const text = safeJsonStringify(msg,);
    // Socket may die mid-send; close() cleanup follows.
    if (text.ok) {
      try {
        ws.send(text.value,);
      } catch { /* ignore */ }
    }
  };

  const broadcast = (
    { roomId, exceptPeerId, msg, }: { roomId: string; exceptPeerId: string; msg: ServerSignalMessage },
  ): void => {
    for (const m of registry.members(roomId,)) {
      if (m.peerId === exceptPeerId) { continue; }
      const ws = sockets.get(key(roomId, m.peerId,),);
      if (ws) { send(ws, msg,); }
    }
  };

  /** Fail closed: absent checker or false/throwing checker denies the join. */
  const canJoin = async (userId: string, roomId: string,): Promise<boolean> => {
    if (!deps.canJoinChat) { return false; }
    try {
      return await deps.canJoinChat(userId, roomId,);
    } catch {
      return false;
    }
  };

  const recordingAllowed = (roomId: string,): boolean =>
    isRecordingAllowed(
      { recording: deps.config.recording, consentAllParty: deps.config.consentAllParty, },
      registry.members(roomId,),
    );

  /** Recompute + broadcast recording state to every member (except "" = nobody). */
  const broadcastRecordingState = (roomId: string,): void => {
    broadcast({
      roomId,
      exceptPeerId: "",
      msg: { type: "recording-state", allowed: recordingAllowed(roomId,), },
    },);
  };

  const authenticateUser = async (request: Request,): Promise<string | Response> => {
    const result = await authenticateRequest({
      request,
      database: deps.database,
      authConfig: deps.authConfig,
    },);

    if (result instanceof Response) { return result; }
    const { userId, } = result.context as RequestContext;
    if (!userId) { return jsonResponse(401, { error: "authentication required", },); }
    return userId;
  };

  return {
    registry,
    websocket: {
      data: undefined as unknown as RoomSocketData,
      idleTimeout: 120,
      async open(ws,) {
        if (!(await canJoin(ws.data.userId, ws.data.roomId,))) {
          audit("chat_access_denied", { userId: ws.data.userId, roomId: ws.data.roomId, },);
          send(ws, { type: "error", message: "chat_access_denied", },);
          ws.close(1008, "chat_access_denied",);
          return;
        }

        const joined = registry.join(ws.data.roomId, {
          peerId: ws.data.peerId,
          userId: ws.data.userId,
        },);

        if (!joined.ok) {
          send(ws, { type: "error", message: joined.error, },);
          ws.close(1008, joined.error,);
          return;
        }

        sockets.set(key(ws.data.roomId, ws.data.peerId,), ws,);
        send(ws, {
          type: "peers",
          self: ws.data.peerId,
          peers: joined.members.filter((m,) => m.peerId !== ws.data.peerId),
        },);

        broadcast({
          roomId: ws.data.roomId,
          exceptPeerId: ws.data.peerId,
          msg: { type: "peer-joined", peerId: ws.data.peerId, userId: ws.data.userId, },
        },);

        broadcastRecordingState(ws.data.roomId,);
      },
      message(ws, message,) {
        if (typeof message !== "string") {
          send(ws, { type: "error", message: "text frames only", },);
          return;
        }

        const parsed = parseClientSignalMessage(message,);
        if (parsed === null) {
          send(ws, { type: "error", message: "invalid signal message", },);
          return;
        }

        if (parsed.type === "leave") {
          leaveRoom(ws,);
          ws.close(1000, "leave",);
          return;
        }

        if (parsed.type === "consent") {
          if (registry.setConsent(ws.data.roomId, ws.data.peerId, parsed.granted,)) {
            audit("consent", {
              userId: ws.data.userId,
              roomId: ws.data.roomId,
              peerId: ws.data.peerId,
              granted: parsed.granted,
            },);

            broadcast({
              roomId: ws.data.roomId,
              exceptPeerId: "",
              msg: { type: "consent", peerId: ws.data.peerId, granted: parsed.granted, },
            },);

            broadcastRecordingState(ws.data.roomId,);
          }

          return;
        }

        if (parsed.type === "record-start") {
          // No recorder exists yet; this gate is what a future recorder MUST
          // pass before capturing anything. Denied starts are audit-logged.
          const allowed = recordingAllowed(ws.data.roomId,);
          audit(allowed ? "record_start_allowed" : "record_start_denied", {
            userId: ws.data.userId,
            roomId: ws.data.roomId,
            peerId: ws.data.peerId,
          },);

          if (!allowed) {
            send(ws, { type: "error", message: "recording_not_allowed", },);
            return;
          }

          broadcastRecordingState(ws.data.roomId,);
          return;
        }

        const routed = registry.route({
          roomId: ws.data.roomId,
          fromPeerId: ws.data.peerId,
          toPeerId: parsed.to,
          payload: parsed,
        },);

        if (!routed.ok) {
          send(ws, { type: "error", message: routed.error, },);
          return;
        }

        const target = sockets.get(key(ws.data.roomId, routed.to.peerId,),);
        if (!target) {
          send(ws, { type: "error", message: "unknown_recipient", },);
          return;
        }

        if (parsed.type === "ice") {
          send(target, { type: "ice", from: ws.data.peerId, candidate: parsed.candidate, },);
        } else {
          send(target, { type: parsed.type, from: ws.data.peerId, sdp: parsed.sdp, },);
        }
      },
      close(ws,) {
        leaveRoom(ws,);
      },
    },
    async handleRoomUpgrade(request, server, headers,) {
      if (request.headers.get("upgrade",)?.toLowerCase() !== "websocket") {
        return textResponse(426, "WebSocket upgrade required",);
      }

      if (!isMeshRoomEnabled(deps.config,)) {
        return textResponse(404, "Not Found",);
      }

      const userIdOrResponse = await authenticateUser(request,);
      if (userIdOrResponse instanceof Response) { return userIdOrResponse; }
      const origin = request.headers.get("origin",);
      if (origin !== null) {
        let sameOrigin = false;
        try {
          sameOrigin = new URL(origin,).host === new URL(request.url,).host;
        } catch {
          sameOrigin = false;
        }

        if (!sameOrigin && !(deps.allowedOrigins ?? []).includes(origin,)) {
          return textResponse(403, "Cross-origin room upgrades are rejected",);
        }
      }

      const roomId = new URL(request.url,).searchParams.get("roomId",) ?? "";
      if (!isValidRoomId(roomId,)) {
        return textResponse(400, "Invalid ?roomId=<chat-scoped room id>",);
      }

      if (!(await canJoin(userIdOrResponse, roomId,))) {
        audit("chat_access_denied", { userId: userIdOrResponse, roomId, },);
        return jsonResponse(403, { error: "chat_access_denied", },);
      }

      const upgraded = server.upgrade(request, {
        data: { roomId, peerId: peerIdFactory(), userId: userIdOrResponse, },
        headers,
      },);

      return upgraded ? undefined : textResponse(400, "WebSocket upgrade failed",);
    },
    async handleRoomIce(request,) {
      if (!isMeshRoomEnabled(deps.config,)) {
        return textResponse(404, "Not Found",);
      }

      const userIdOrResponse = await authenticateUser(request,);
      if (userIdOrResponse instanceof Response) { return userIdOrResponse; }
      const config = deps.config;

      // Ephemeral TURN: mint short-lived creds per session user. Fail closed
      // (503) when ephemeral mode has no secret — belt+braces over config
      // validation. Creds are returned to the authenticated user only and
      // never logged.
      let iceServers: IceServer[];
      if (config.turnMode === "ephemeral-coturn") {
        if (!config.turnSecret) { return jsonResponse(503, { error: "turn_unavailable", },); }
        let creds: EphemeralTurnCredentials;
        try {
          creds = mintEphemeralTurnCredentials(
            config.turnSecret,
            userIdOrResponse,
            config.turnTtlSec,
          );
        } catch {
          return jsonResponse(503, { error: "turn_unavailable", },);
        }

        iceServers = toIceServers(config, creds,);
      } else {
        iceServers = toIceServers(config,);
      }

      const body: {
        iceServers: IceServer[];
        maxParticipants: number;
        recording: string;
        consentAllParty: boolean;
        mediamtx?: { whipBase?: string; whepBase?: string };
      } = {
        iceServers,
        maxParticipants: config.maxParticipants,
        recording: config.recording,
        consentAllParty: config.consentAllParty,
      };

      if (config.mediamtxWhipBase !== undefined || config.mediamtxWhepBase !== undefined) {
        body.mediamtx = { whipBase: config.mediamtxWhipBase, whepBase: config.mediamtxWhepBase, };
      }

      return jsonResponse(200, body,);
    },
  };

  function leaveRoom(ws: Bun.ServerWebSocket<RoomSocketData>,): void {
    sockets.delete(key(ws.data.roomId, ws.data.peerId,),);
    if (registry.leave(ws.data.roomId, ws.data.peerId,)) {
      broadcast({
        roomId: ws.data.roomId,
        exceptPeerId: ws.data.peerId,
        msg: { type: "peer-left", peerId: ws.data.peerId, },
      },);

      broadcastRecordingState(ws.data.roomId,);
    }
  }
}
