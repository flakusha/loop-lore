// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { buildChatListViewModel, type ChatListRow, } from "./chat-list";

const row = (overrides: Partial<ChatListRow> = {},): ChatListRow => ({
  id: "chat-1",
  name: "Alpha",
  type: "group",
  is_pinned: "unpinned",
  updated_at: "2026-12-01T00:00:00Z",
  created_at: "2026-11-01T00:00:00Z",
  world_name: "World A",
  location_name: "Tavern",
  encryption_level: "none",
  participant_count: 3,
  last_message: "Hello",
  ...overrides,
});

describe("buildChatListViewModel", () => {
  test("projects every snake_case row field to camelCase", () => {
    const input = row({
      id: "c-42",
      name: "Chat 42",
      type: "direct",
      is_pinned: "pinned",
      updated_at: "2026-12-20T10:00:00Z",
      created_at: "2026-10-05T09:00:00Z",
      world_name: "Eldoria",
      location_name: "Market",
      encryption_level: "e2e",
      participant_count: 7,
      last_message: "Last line",
    },);

    expect(buildChatListViewModel({ rows: [input,], page: 1, pageSize: 10, total: 1, },),).toEqual({
      chats: [{
        id: "c-42",
        name: "Chat 42",
        type: "direct",
        isPinned: true,
        updatedAt: "2026-12-20T10:00:00Z",
        createdAt: "2026-10-05T09:00:00Z",
        worldName: "Eldoria",
        locationName: "Market",
        encryptionLevel: "e2e",
        participantCount: 7,
        lastMessage: "Last line",
      },],
      page: 1,
      pageSize: 10,
      total: 1,
      hasMore: false,
    },);
  });

  test("isPinned is true only for the exact string 'pinned'", () => {
    const values = ["pinned", "unpinned", "PINNED", " pinned", "", "true",];
    const model = buildChatListViewModel({
      rows: values.map((is_pinned,) => row({ is_pinned, },)),
      page: 1,
      pageSize: 10,
      total: values.length,
    },);

    expect(model.chats.map((chat,) => chat.isPinned),).toEqual([true, false, false, false, false, false,],);
  });

  test("preserves raw unescaped text and null fields verbatim", () => {
    const raw = "<script>alert(\"x\")</script> & 'quotes'";
    const model = buildChatListViewModel({
      rows: [row({ name: raw, world_name: raw, last_message: raw, location_name: null, },),],
      page: 1,
      pageSize: 10,
      total: 1,
    },);

    expect(model.chats[0]?.name,).toBe(raw,);
    expect(model.chats[0]?.worldName,).toBe(raw,);
    expect(model.chats[0]?.lastMessage,).toBe(raw,);
    expect(model.chats[0]?.locationName,).toBeNull();
  });

  test("hasMore is false when (page - 1) * pageSize + pageSize equals total", () => {
    expect(buildChatListViewModel({ rows: [], page: 1, pageSize: 10, total: 10, },).hasMore,).toBe(false,);
    expect(buildChatListViewModel({ rows: [], page: 2, pageSize: 10, total: 20, },).hasMore,).toBe(false,);
    expect(buildChatListViewModel({ rows: [], page: 3, pageSize: 5, total: 15, },).hasMore,).toBe(false,);
    expect(buildChatListViewModel({ rows: [], page: 1, pageSize: 10, total: 0, },).hasMore,).toBe(false,);
  });

  test("hasMore is true only when the next page starts before total", () => {
    expect(buildChatListViewModel({ rows: [], page: 1, pageSize: 10, total: 11, },).hasMore,).toBe(true,);
    expect(buildChatListViewModel({ rows: [], page: 2, pageSize: 10, total: 21, },).hasMore,).toBe(true,);
    expect(buildChatListViewModel({ rows: [], page: 3, pageSize: 5, total: 14, },).hasMore,).toBe(false,);
    expect(buildChatListViewModel({ rows: [], page: 2, pageSize: 10, total: 10, },).hasMore,).toBe(false,);
  });

  test("echoes pagination metadata and returns an empty chats array for no rows", () => {
    expect(buildChatListViewModel({ rows: [], page: 4, pageSize: 25, total: 200, },),).toEqual({
      chats: [],
      page: 4,
      pageSize: 25,
      total: 200,
      hasMore: true,
    },);
  });
});
