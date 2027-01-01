// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { combineWebsocketHandlers, } from "./combined-ws";

function fakeSocket(data: unknown,) {
  return { data, } as never;
}

describe("combineWebsocketHandlers", () => {
  test("dispatches by socket-data shape to terminal vs room", () => {
    const calls: string[] = [];
    const terminal = {
      open: () => calls.push("terminal-open",),
      message: () => calls.push("terminal-message",),
      close: () => calls.push("terminal-close",),
    } as never;

    const room = {
      open: () => calls.push("room-open",),
      message: () => calls.push("room-message",),
      close: () => calls.push("room-close",),
    } as never;

    const combined = combineWebsocketHandlers(terminal, room,);
    expect(combined.idleTimeout,).toBe(960,);
    const termWs = fakeSocket({ session: {}, },);
    const roomWs = fakeSocket({ roomId: "c1", peerId: "p1", userId: "u1", },);
    combined.open?.(termWs,);
    combined.open?.(roomWs,);
    combined.message?.(termWs, "hi",);
    combined.message?.(roomWs, "hi",);
    combined.close?.(termWs, 1000, "done",);
    combined.close?.(roomWs, 1000, "done",);
    expect(calls,).toEqual([
      "terminal-open",
      "room-open",
      "terminal-message",
      "room-message",
      "terminal-close",
      "room-close",
    ],);
  });
});
