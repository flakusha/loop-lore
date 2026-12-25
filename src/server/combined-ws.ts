// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * One Bun.serve websocket handler dispatching to the terminal gateway or
 * the remote-media room gateway by socket-data shape: terminal sockets
 * carry a `session` bag, room sockets carry `roomId`/`peerId`.
 */
import type { RoomSocketData, } from "../remote-media/room/signaling";
import type { TerminalSocketData, } from "./terminal-ws";

type CombinedSocketData = TerminalSocketData | RoomSocketData;

export function combineWebsocketHandlers(
  terminal: Bun.WebSocketHandler<TerminalSocketData>,
  room: Bun.WebSocketHandler<RoomSocketData>,
): Bun.WebSocketHandler<CombinedSocketData> {
  return {
    data: undefined as unknown as CombinedSocketData,
    // ponytail: terminal's 960s ceiling wins over the room gateway's 120s;
    // give room sockets their own idle timer only if idle rooms matter.
    idleTimeout: 960,
    open(ws,) {
      if ("session" in ws.data) {
        terminal.open?.(ws as unknown as Bun.ServerWebSocket<TerminalSocketData>,);
      } else {
        room.open?.(ws as unknown as Bun.ServerWebSocket<RoomSocketData>,);
      }
    },
    message(ws, message,) {
      if ("session" in ws.data) {
        terminal.message?.(ws as unknown as Bun.ServerWebSocket<TerminalSocketData>, message,);
      } else {
        room.message?.(ws as unknown as Bun.ServerWebSocket<RoomSocketData>, message,);
      }
    },
    close(ws, code, reason,) {
      if ("session" in ws.data) {
        terminal.close?.(ws as unknown as Bun.ServerWebSocket<TerminalSocketData>, code, reason,);
      } else {
        room.close?.(ws as unknown as Bun.ServerWebSocket<RoomSocketData>, code, reason,);
      }
    },
  };
}
