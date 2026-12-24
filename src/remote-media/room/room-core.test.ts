// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { isValidRoomId, RoomRegistry, } from "./room-core";

const member = (peerId: string, userId = `u-${peerId}`,) => ({ peerId, userId, });

describe("RoomRegistry", () => {
  test("join lists members and rejects duplicate peer", () => {
    const reg = new RoomRegistry(3,);
    expect(reg.join("chat-1", member("p1",),),).toEqual({ ok: true, members: [member("p1",),], },);
    expect(reg.join("chat-1", member("p2",),),).toMatchObject({ ok: true, },);
    expect(reg.join("chat-1", member("p1",),),).toEqual({ ok: false, error: "duplicate_peer", },);
    expect(reg.members("chat-1",),).toHaveLength(2,);
  });

  test("join enforces maxParticipants and roomId validation", () => {
    const reg = new RoomRegistry(2,);
    reg.join("chat-1", member("p1",),);
    reg.join("chat-1", member("p2",),);
    expect(reg.join("chat-1", member("p3",),),).toEqual({ ok: false, error: "room_full", },);
    expect(reg.join("bad room!", member("p9",),),).toEqual({ ok: false, error: "invalid_room", },);
    expect(isValidRoomId("chat_ABC-123",),).toBe(true,);
    expect(isValidRoomId("",),).toBe(false,);
  });

  test("route addresses peer-to-peer and rejects strangers/self", () => {
    const reg = new RoomRegistry(3,);
    reg.join("chat-1", member("p1",),);
    reg.join("chat-1", member("p2",),);
    expect(reg.route({ roomId: "chat-1", fromPeerId: "p1", toPeerId: "p2", payload: { sdp: "x", }, },),).toEqual({
      ok: true,
      to: member("p2",),
      payload: { sdp: "x", },
    },);

    expect(reg.route({ roomId: "chat-1", fromPeerId: "p1", toPeerId: "p1", payload: {}, },),).toEqual({
      ok: false,
      error: "invalid_recipient",
    },);

    expect(reg.route({ roomId: "chat-1", fromPeerId: "p1", toPeerId: "ghost", payload: {}, },),).toEqual({
      ok: false,
      error: "unknown_recipient",
    },);

    expect(reg.route({ roomId: "chat-1", fromPeerId: "ghost", toPeerId: "p2", payload: {}, },),).toEqual({
      ok: false,
      error: "unknown_sender",
    },);

    expect(reg.route({ roomId: "chat-2", fromPeerId: "p1", toPeerId: "p2", payload: {}, },),).toEqual({
      ok: false,
      error: "unknown_sender",
    },);
  });

  test("leave removes member and drops empty room", () => {
    const reg = new RoomRegistry(3,);
    reg.join("chat-1", member("p1",),);
    reg.join("chat-1", member("p2",),);
    expect(reg.leave("chat-1", "p1",),).toBe(true,);
    expect(reg.members("chat-1",),).toEqual([member("p2",),],);
    expect(reg.leave("chat-1", "p1",),).toBe(false,);
    expect(reg.leave("chat-1", "p2",),).toBe(true,);
    expect(reg.hasRoom("chat-1",),).toBe(false,);
  });
});
