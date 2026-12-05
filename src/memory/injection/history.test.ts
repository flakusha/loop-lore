// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createTestDb, } from "../../test-utils/create-test-db";
import { loadInjectionHistory, } from "./history";

describe("loadInjectionHistory", () => {
  test("keeps this chat's history when 200 newer rows belong to other chats", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const foreignRows = Array.from({ length: 201, }, (_, i,) => ({
        id: `foreign-${i}`,
        memory_id: `foreign-memory-${i}`,
        actor_id: "actor-1",
        user_id: null,
        action: "inject",
        details: JSON.stringify({ chatId: "other-chat", turnNumber: i + 1, },),
        created_at: `2026-12-05T00:00:${String(i % 60,).padStart(2, "0",)}Z`,
      }),);

      await db.insertInto("memory_audit_log",).values([
        ...foreignRows,
        {
          id: "target-row",
          memory_id: "target-memory",
          actor_id: "actor-1",
          user_id: null,
          action: "inject",
          details: JSON.stringify({ chatId: "target-chat", turnNumber: 42, },),
          created_at: "2026-01-01T00:00:00Z",
        },
      ],).execute();

      const history = await loadInjectionHistory(db, "target-chat",);
      expect(history.get("target-memory",),).toBe(42,);
      expect(history.size,).toBe(1,);
    } finally {
      sqlite.close();
    }
  });
});
