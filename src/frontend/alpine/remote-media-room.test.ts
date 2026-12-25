// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { remoteMediaRoomFactory, } from "./remote-media-room";

describe("remoteMediaRoomFactory", () => {
  test("starts idle and unjoined, initRoom binds the room id", () => {
    const room = remoteMediaRoomFactory();
    expect(room.joined,).toBe(false,);
    expect(room.peers,).toEqual([],);
    expect(room.error,).toBe("",);
    room.initRoom("chat-1",);
    expect(room._roomId,).toBe("chat-1",);
    room.leaveRoom();
    expect(room.joined,).toBe(false,);
  });
});
