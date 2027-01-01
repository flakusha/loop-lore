// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness memory tools: store/recall are scoped to the executing chat from
 * the execution context — params can never widen the scope.
 * Resource contract: ONE in-memory migrated DB per test, own ids.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { ToolExecutionContext, } from "../plugins/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertActors, } from "../test-utils/insert-helpers";
import { MEMORY_RECALL, MEMORY_REMEMBER, memoryRecallTool, memoryRememberTool, } from "./memory-tools";

let fixture: TestDb;
const userId = "user-memory-tools";
const actorId = "actor-memory-tools";
const chatA = "chat-memory-a";
const chatB = "chat-memory-b";

function ctx(chatId: string,): ToolExecutionContext {
  return { db: fixture.db, actorId, chatId, };
}

beforeEach(async () => {
  fixture = await createTestDb();
  await fixture.db.insertInto("users",).values({
    id: userId,
    username: "memory-tools",
    display_name: "Memory Tools",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(fixture.db, "Memory Actor", {
    id: actorId,
    actor_type: "character",
    owner_id: userId,
    agent_type: "ai",
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  for (const chatId of [chatA, chatB,]) {
    await fixture.db.insertInto("chats",).values({
      id: chatId,
      name: `Memory ${chatId}`,
      type: "direct",
      mode: "direct",
      created_by: userId,
      max_turns: null,
    } as never,).execute();
  }
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

describe("harness memory tools", () => {
  it("remember then recall in the same chat", async () => {
    const stored = await memoryRememberTool.handler(
      { content: "deploy uses rtol 1e-3", keywords: ["deploy",], },
      ctx(chatA,),
    );

    expect(stored.isError,).not.toBe(true,);
    const recalled = await memoryRecallTool.handler({}, ctx(chatA,),);
    expect(recalled.content,).toContain("deploy uses rtol 1e-3",);
  });

  it("never leaks across chats, and param-supplied chat ids are inert", async () => {
    await memoryRememberTool.handler({ content: "secret-a", chatId: chatB, actorId: "intruder", }, ctx(chatA,),);
    const other = await memoryRecallTool.handler({}, ctx(chatB,),);
    expect(other.content,).not.toContain("secret-a",);
    const own = await memoryRecallTool.handler({}, ctx(chatA,),);
    expect(own.content,).toContain("secret-a",);
  });

  it("refuses without an execution context", async () => {
    const result = await memoryRememberTool.handler({ content: "x", },);
    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("memory_unbound",);
    expect(memoryRecallTool.name,).toBe(MEMORY_RECALL,);
    expect(memoryRememberTool.name,).toBe(MEMORY_REMEMBER,);
  });
});
