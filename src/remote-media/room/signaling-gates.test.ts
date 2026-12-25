// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { AuthConfig, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { parseRemoteMediaConfig, type RemoteMediaConfig, } from "../config";
import {
  createRoomGateway,
  parseClientSignalMessage,
  type RoomGateway,
  type RoomSocketData,
} from "./signaling";

const MESH = { REMOTE_MEDIA_ENABLED: "1", REMOTE_MEDIA_PROVIDER: "mesh", };

function directConfig(overrides: Record<string, unknown>,): RemoteMediaConfig {
  return { ...parseRemoteMediaConfig(MESH,), ...overrides, } as unknown as RemoteMediaConfig;
}

interface GwOpts {
  config?: RemoteMediaConfig;
  canJoinChat?: ((userId: string, roomId: string,) => Promise<boolean> | boolean) | null;
  peerIds?: string[];
}

function makeGateway(userId: string | null = "u1", opts: GwOpts = {},) {
  const peerIds = [...(opts.peerIds ?? ["peer-1",]),];
  return createRoomGateway({
    config: opts.config ?? parseRemoteMediaConfig(MESH,),
    database: {} as Kysely<DB>,
    authConfig: {} as AuthConfig,
    canJoinChat: opts.canJoinChat === null ? undefined : (opts.canJoinChat ?? (() => true)),
    peerIdFactory: () => peerIds.shift() ?? "peer-x",
    authenticateRequest: (() =>
      userId
        ? { context: { userId, userRole: "user", sessionId: null, }, }
        : new Response("no", { status: 401, },)) as never,
  },);
}

type Gateway = RoomGateway;

type SentFrame = Record<string, unknown>;
function fakeSocket(data: RoomSocketData,) {
  const sent: SentFrame[] = [];
  let closeInfo: [number, string,] | null = null;
  const ws = {
    data,
    readyState: 1,
    send(text: string,) {
      sent.push(JSON.parse(text,) as SentFrame,);
    },
    close(code?: number, reason?: string,) {
      closeInfo = [code ?? 1000, reason ?? "",];
    },
  };

  return { ws: ws as never, sent, closeInfo: () => closeInfo, };
}

function stubServer() {
  const bag: { data: RoomSocketData | null } = { data: null, };
  const server = {
    upgrade: (_req: Request, o: { data: RoomSocketData },): boolean => {
      bag.data = o.data;
      return true;
    },
    requestIP: () => ({ address: "127.0.0.1", family: 4, port: 1, }),
  };

  return { bag, server: server as unknown as Bun.Server<RoomSocketData>, };
}

const iceReq = (): Request => new Request("http://localhost/api/v1/remote-media/ice",);
const wsReq = (): Request =>
  new Request("http://localhost/api/v1/remote-media/room?roomId=chat-1", { headers: { upgrade: "websocket", }, },);

type Ws = unknown;
async function open(gw: Gateway, ws: Ws,) {
  await (gw.websocket.open as (w: Ws,) => Promise<void>)(ws,);
}

function sendMsg(gw: Gateway, ws: Ws, payload: unknown,) {
  (gw.websocket.message as (w: Ws, m: string,) => void)(ws, JSON.stringify(payload,),);
}

function closeWs(gw: Gateway, ws: Ws,) {
  (gw.websocket.close as (w: Ws,) => void)(ws,);
}

describe("chat-access gate", () => {
  test("checker deny at upgrade -> 403, no upgrade", async () => {
    const gw = makeGateway("u1", { canJoinChat: () => false, },);
    const { bag, server, } = stubServer();
    const res = await gw.handleRoomUpgrade(wsReq(), server, new Headers(),);
    expect(res?.status,).toBe(403,);
    expect(bag.data,).toBeNull();
  });

  test("checker absent at upgrade -> fail closed 403", async () => {
    const gw = makeGateway("u1", { canJoinChat: null, },);
    const { bag, server, } = stubServer();
    expect((await gw.handleRoomUpgrade(wsReq(), server, new Headers(),))?.status,).toBe(403,);
    expect(bag.data,).toBeNull();
  });

  test("checker deny on socket open -> error frame + close, no join", async () => {
    const gw = makeGateway("u1", { canJoinChat: async () => false, },);
    const s = fakeSocket({ roomId: "chat-1", peerId: "peer-1", userId: "u1", },);
    await open(gw, s.ws,);
    expect(s.sent,).toEqual([{ type: "error", message: "chat_access_denied", },],);
    expect(s.closeInfo(),).toEqual([1008, "chat_access_denied",],);
    expect(gw.registry.members("chat-1",),).toEqual([],);
  });

  test("checker absent on socket open -> fail closed", async () => {
    const gw = makeGateway("u1", { canJoinChat: null, },);
    const s = fakeSocket({ roomId: "chat-1", peerId: "peer-1", userId: "u1", },);
    await open(gw, s.ws,);
    expect(s.sent,).toEqual([{ type: "error", message: "chat_access_denied", },],);
    expect(gw.registry.members("chat-1",),).toEqual([],);
  });

  test("checker receives (userId, roomId-as-chatId)", async () => {
    const seen: string[][] = [];
    const gw = makeGateway("u1", {
      canJoinChat: (userId, roomId,) => {
        seen.push([userId, roomId,],);
        return true;
      },
    },);

    const { server, } = stubServer();
    await gw.handleRoomUpgrade(wsReq(), server, new Headers(),);
    expect(seen,).toEqual([["u1", "chat-1",],],);
  });
});

describe("consent + recording gate (signaling)", () => {
  async function joinedPair() {
    const gw = makeGateway("u1", {
      config: directConfig({ recording: "consented", consentAllParty: true, },),
      peerIds: ["peer-1", "peer-2",],
    },);

    const a = fakeSocket({ roomId: "chat-1", peerId: "peer-1", userId: "u1", },);
    const b = fakeSocket({ roomId: "chat-1", peerId: "peer-2", userId: "u2", },);
    await open(gw, a.ws,);
    await open(gw, b.ws,);
    return { gw, a, b, };
  }

  test("consent broadcasts; recording-state flips only when all consented", async () => {
    const { gw, a, b, } = await joinedPair();
    expect(b.sent.filter((f,) => f.type === "recording-state"),).toContainEqual({
      type: "recording-state",
      allowed: false,
    },);

    sendMsg(gw, a.ws, { type: "consent", granted: true, },);
    expect(b.sent,).toContainEqual({ type: "consent", peerId: "peer-1", granted: true, },);
    expect(a.sent[a.sent.length - 1],).toEqual({ type: "recording-state", allowed: false, },);

    sendMsg(gw, b.ws, { type: "consent", granted: true, },);
    expect(a.sent[a.sent.length - 1],).toEqual({ type: "recording-state", allowed: true, },);
    expect(b.sent[b.sent.length - 1],).toEqual({ type: "recording-state", allowed: true, },);

    sendMsg(gw, b.ws, { type: "consent", granted: false, },);
    expect(a.sent[a.sent.length - 1],).toEqual({ type: "recording-state", allowed: false, },);
  });

  test("record-start blocked before all-party consent, allowed after", async () => {
    const { gw, a, b, } = await joinedPair();
    sendMsg(gw, a.ws, { type: "record-start", },);
    expect(a.sent[a.sent.length - 1],).toEqual({ type: "error", message: "recording_not_allowed", },);
    expect(b.sent.some((f,) => f.type === "error"),).toBe(false,);

    sendMsg(gw, a.ws, { type: "consent", granted: true, },);
    sendMsg(gw, b.ws, { type: "consent", granted: true, },);
    const before = a.sent.length;
    sendMsg(gw, a.ws, { type: "record-start", },);
    expect(a.sent.slice(before,),).toEqual([{ type: "recording-state", allowed: true, },],);
  });

  test("leave recomputes recording-state for remaining members", async () => {
    const { gw, a, b, } = await joinedPair();
    sendMsg(gw, a.ws, { type: "consent", granted: true, },);
    sendMsg(gw, b.ws, { type: "consent", granted: true, },);
    closeWs(gw, b.ws,);
    expect(a.sent[a.sent.length - 1],).toEqual({ type: "recording-state", allowed: true, },);
    closeWs(gw, a.ws,);
    expect(gw.registry.members("chat-1",),).toEqual([],);
  });

  test("parse: consent requires boolean granted; record-start accepted", () => {
    expect(parseClientSignalMessage('{"type":"consent","granted":true}',),).toEqual({
      type: "consent",
      granted: true,
    },);

    expect(parseClientSignalMessage('{"type":"consent","granted":"yes"}',),).toBeNull();
    expect(parseClientSignalMessage('{"type":"record-start"}',),).toEqual({ type: "record-start", },);
  });
});

describe("ICE endpoint hardening", () => {
  test("static: recording/consent fields present, mediamtx omitted when unconfigured", async () => {
    const gw = makeGateway("u1", {
      config: directConfig({ recording: "consented", consentAllParty: true, turnMode: "static", },),
    },);

    const res = await gw.handleRoomIce(iceReq(),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.recording,).toBe("consented",);
    expect(body.consentAllParty,).toBe(true,);
    expect(body.mediamtx,).toBeUndefined();
  });

  test("mediamtx bases exposed only when configured", async () => {
    const gw = makeGateway("u1", {
      config: directConfig({
        mediamtxWhipBase: "http://mtx:8889/whip",
        mediamtxWhepBase: "http://mtx:8889/whep",
      },),
    },);

    const body = (await (await gw.handleRoomIce(iceReq(),)).json()) as Record<string, unknown>;
    expect(body.mediamtx,).toEqual({ whipBase: "http://mtx:8889/whip", whepBase: "http://mtx:8889/whep", },);
  });

  test("ephemeral without secret -> 503 fail closed", async () => {
    const gw = makeGateway("u1", {
      config: directConfig({ turnMode: "ephemeral-coturn", turnSecret: undefined, turnTtlSec: 3600, },),
    },);

    expect((await gw.handleRoomIce(iceReq(),)).status,).toBe(503,);
  });

  test("ephemeral mints per-user creds (real mint, fixed secret)", async () => {
    const gw = makeGateway("u1", {
      config: directConfig({
        turnMode: "ephemeral-coturn",
        turnSecret: "test-turn-secret",
        turnTtlSec: 3600,
        turnUrls: ["turn:turn.example.com:3478",],
      },),
    },);

    const body = (await (await gw.handleRoomIce(iceReq(),)).json()) as {
      iceServers: Array<{ urls: string[]; username?: string; credential?: string }>;
    };

    const turn = body.iceServers.find((s,) => s.urls.some((u,) => u.startsWith("turn:",)));
    expect(turn?.username,).toMatch(/^\d+:u1$/,);
    expect(turn?.credential,).toBeTruthy();
    expect(turn?.credential,).not.toBe("test-turn-secret",);
  });
});
