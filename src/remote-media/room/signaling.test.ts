// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { parseRemoteMediaConfig, type RemoteMediaConfig, } from "../config";
import {
  createRoomGateway,
  isMeshRoomEnabled,
  isRoomIceRequest,
  isRoomUpgradeRequest,
  parseClientSignalMessage,
  ROOM_ICE_PATH,
  ROOM_WS_PATH,
  type RoomSocketData,
} from "./signaling";

interface MakeGatewayOpts {
  config?: RemoteMediaConfig;
  /** `null` = omit the checker entirely (fail-closed absent case). */
  canJoinChat?: ((userId: string, roomId: string,) => Promise<boolean> | boolean) | null;
  peerIds?: string[];
  logger?: unknown;
}

function makeGateway(
  env: Readonly<Record<string, string | undefined>>,
  userId: string | null = "u1",
  opts: MakeGatewayOpts = {},
) {
  const peerIds = [...(opts.peerIds ?? ["peer-1",]),];
  return createRoomGateway({
    config: opts.config ?? parseRemoteMediaConfig(env,),
    database: {} as Kysely<DB>,
    authConfig: {} as AuthConfig,
    logger: opts.logger as never,
    // Default: allow (Phase-0 tests predate the gate); deny/absent covered in signaling-gates.test.ts.
    canJoinChat: opts.canJoinChat === null ? undefined : (opts.canJoinChat ?? (() => true)),
    peerIdFactory: () => peerIds.shift() ?? "peer-x",
    authenticateRequest: (() =>
      userId
        ? { context: { userId, userRole: "user", sessionId: null, }, }
        : new Response("no", { status: 401, },)) as never,
  },);
}

function stubServer() {
  const bag: { data: RoomSocketData | null } = { data: null, };
  const server = {
    upgrade: (_req: Request, opts: { data: RoomSocketData },): boolean => {
      bag.data = opts.data;
      return true;
    },
    requestIP: () => ({ address: "127.0.0.1", family: 4, port: 1, }),
  };

  return { bag, server: server as unknown as Bun.Server<RoomSocketData>, };
}

const iceReq = (): Request => new Request("http://localhost/api/v1/remote-media/ice",);
const wsReq = (url = "http://localhost/api/v1/remote-media/room?roomId=chat-1",): Request =>
  new Request(url, { headers: { upgrade: "websocket", }, },);

const MESH = { REMOTE_MEDIA_ENABLED: "1", REMOTE_MEDIA_PROVIDER: "mesh", };

describe("mesh gate", () => {
  test("disabled or non-mesh provider -> ICE 404 and upgrade 404", async () => {
    for (
      const env of [
        {},
        { REMOTE_MEDIA_ENABLED: "1", REMOTE_MEDIA_PROVIDER: "livekit", },
        { REMOTE_MEDIA_PROVIDER: "mesh", },
      ]
    ) {
      const gw = makeGateway(env,);
      expect(isMeshRoomEnabled(parseRemoteMediaConfig(env,),),).toBe(false,);
      expect((await gw.handleRoomIce(iceReq(),)).status,).toBe(404,);
      const { server, } = stubServer();
      expect((await gw.handleRoomUpgrade(wsReq(), server, new Headers(),))?.status,).toBe(404,);
    }
  });

  test("enabled mesh -> ICE 200 with iceServers + maxParticipants; unauthenticated -> 401", async () => {
    const gw = makeGateway(MESH,);
    const res = await gw.handleRoomIce(iceReq(),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { iceServers: unknown[]; maxParticipants: number };
    expect(body.maxParticipants,).toBe(8,);
    expect(body.iceServers.length,).toBeGreaterThan(0,);
    expect((await makeGateway(MESH, null,).handleRoomIce(iceReq(),)).status,).toBe(401,);
  });

  test("upgrade requires websocket header, valid roomId, and upgrades with server-minted peerId", async () => {
    const gw = makeGateway(MESH,);
    const { bag, server, } = stubServer();
    expect((await gw.handleRoomUpgrade(wsReq("http://localhost/r?roomId=bad room",), server, new Headers(),))?.status,)
      .toBe(400,);

    expect(bag.data,).toBeNull();
    expect(await gw.handleRoomUpgrade(wsReq(), server, new Headers(),),).toBeUndefined();
    expect(bag.data,).toEqual({ roomId: "chat-1", peerId: "peer-1", userId: "u1", },);
  });
});

describe("room path predicates", () => {
  test("match only the room WS and ICE paths", () => {
    expect(ROOM_WS_PATH,).toBe("/api/v1/remote-media/room",);
    expect(ROOM_ICE_PATH,).toBe("/api/v1/remote-media/ice",);
    expect(isRoomUpgradeRequest(new Request(`http://localhost${ROOM_WS_PATH}?roomId=c1`,),),).toBe(true,);
    expect(isRoomUpgradeRequest(new Request("http://localhost/api/v1/chats",),),).toBe(false,);
    expect(isRoomIceRequest(new Request(`http://localhost${ROOM_ICE_PATH}`,),),).toBe(true,);
    expect(isRoomIceRequest(new Request(`http://localhost${ROOM_ICE_PATH}`, { method: "POST", },),),).toBe(false,);
    expect(isRoomIceRequest(new Request("http://localhost/api/v1/remote-media/room",),),).toBe(false,);
  });
});

describe("parseClientSignalMessage", () => {
  test("accepts offer/answer/ice/leave, rejects junk and oversize", () => {
    expect(parseClientSignalMessage('{"type":"offer","to":"p2","sdp":"v=0"}',),).toEqual({
      type: "offer",
      to: "p2",
      sdp: "v=0",
    },);

    expect(parseClientSignalMessage('{"type":"ice","to":"p2","candidate":{}}',),).toBeTruthy();
    expect(parseClientSignalMessage('{"type":"leave"}',),).toEqual({ type: "leave", },);
    expect(parseClientSignalMessage('{"type":"offer","to":"","sdp":"x"}',),).toBeNull();
    expect(parseClientSignalMessage('{"type":"offer","to":"p2"}',),).toBeNull();
    expect(parseClientSignalMessage("not json",),).toBeNull();
    expect(parseClientSignalMessage("x".repeat(70 * 1024,),),).toBeNull();
  });
});
