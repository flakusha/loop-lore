// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the GET /api/commands registry route.
 * (WIRE-assistant-command-palette-stale-static-list)
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, t, } from "elysia";
import { randomUUID, } from "node:crypto";
import {
  __unregisterCommandForTests,
  listCommands,
  registerCommand,
} from "../../assistant/commands/registry";
import { ChatParticipantRole, } from "../../db/enums";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { commandsRoutes, } from "./index";
import "../../assistant/commands/search";

const TEST_COMMAND = "routes-test-cmd";
const OTHER_TEST_COMMAND = "routes-test-other";

function makeApp(userId: string | null,) {
  const app = new Elysia({ name: "test-commands", },);
  if (userId) { app.derive(() => ({ userId, userRole: "member", })); }
  return app.use(commandsRoutes({},),);
}

describe("GET /api/commands", () => {
  beforeEach(() => {
    if (!listCommands().includes(TEST_COMMAND,)) {
      registerCommand(TEST_COMMAND, () => ({ handled: true, }), { capabilities: ["read-chat",], },);
    }

    if (!listCommands().includes(OTHER_TEST_COMMAND,)) {
      registerCommand(OTHER_TEST_COMMAND, () => ({ handled: true, }), { capabilities: ["read-chat",], },);
    }
  },);

  afterEach(() => {
    __unregisterCommandForTests(TEST_COMMAND,);
    __unregisterCommandForTests(OTHER_TEST_COMMAND,);
    for (const name of listCommands()) {
      if (
        name.startsWith("fresh-cmd-",) || name.startsWith("stub-cmd-",) || name.startsWith("owner-gated-",) ||
        name.startsWith("valved-cmd-",)
      ) {
        __unregisterCommandForTests(name,);
      }
    }
  },);

  it("requires authentication", async () => {
    const app = makeApp(null,);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(401,);
    const body = await res.json() as { error?: string };
    expect(typeof body.error,).toBe("string",);
  });

  it("returns the live registry with description keys", async () => {
    const app = makeApp("user-1",);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: { name: string; descriptionKey: string }[] };
    expect(Array.isArray(body.data,),).toBe(true,);
    const names = body.data.map((entry,) => entry.name);
    expect(names,).toContain(TEST_COMMAND,);
    expect(names,).toContain(OTHER_TEST_COMMAND,);
    for (const entry of body.data) {
      expect(entry.descriptionKey,).toBe(`commands.${entry.name}`,);
    }
  });

  it("exposes the read-only capability manifest shape", async () => {
    const app = makeApp("user-1",);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      data: { name: string; summary: string; category: string; capabilities: string[] }[];
    };

    const names = body.data.map((e,) => e.name);
    expect(new Set(names,).size,).toBe(names.length,);
    expect(names,).toEqual(listCommands(),);
    for (const entry of body.data) {
      expect(entry.summary,).toBe("commands." + entry.name,);
      expect(entry.category.length,).toBeGreaterThan(0,);
      expect(Array.isArray(entry.capabilities,),).toBe(true,);
      expect("mutatesState" in entry,).toBe(false,);
    }

    const probe = body.data.find((e,) => e.name === TEST_COMMAND);
    expect(probe?.capabilities,).toEqual(["read-chat",],);
    expect(probe?.category,).toBe("read-chat",);
  });

  it("includes the omni-search /search command with its description key", async () => {
    const app = makeApp("user-1",);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: { name: string; descriptionKey: string }[] };
    const search = body.data.find((entry,) => entry.name === "search");
    expect(search,).toBeDefined();
    expect(search!.descriptionKey,).toBe("commands.search",);
  });

  it("includes new commands without an FE rebuild", async () => {
    const app = makeApp("user-1",);
    const freshName = `fresh-cmd-${Date.now()}`;
    registerCommand(freshName, () => ({ handled: true, }), { capabilities: ["read-chat",], },);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: { name: string; descriptionKey: string }[] };
    expect(body.data.map((entry,) => entry.name),).toContain(freshName,);
  });

  it("excludes stub commands registered with available:false", async () => {
    const app = makeApp("user-1",);
    const stubName = `stub-cmd-${Date.now()}`;
    registerCommand(stubName, () => ({ handled: true, }), { available: false, capabilities: ["read-chat",], },);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: { name: string; descriptionKey: string }[] };
    const names = body.data.map((entry,) => entry.name);
    expect(names,).not.toContain(stubName,);
  });

  it("attaches requiredRole + roleInChat for a member-scoped request", async () => {
    const tdb: TestDb = await createTestDb();
    try {
      const ownerId = randomUUID();
      const memberId = randomUUID();
      const chatId = randomUUID();
      await insertUsers(tdb.db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
      await insertUsers(tdb.db, `member-${memberId}`, "Member", { id: memberId, } as never,);
      await insertActors(tdb.db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
      await insertActors(tdb.db, "Member", { id: memberId, user_id: memberId, owner_id: memberId, } as never,);
      await insertChats(tdb.db, "Role Chat", ownerId, { id: chatId, } as never,);
      await insertChatParticipants(tdb.db, chatId, ownerId, { role_in_chat: ChatParticipantRole.Owner, } as never,);
      await insertChatParticipants(tdb.db, chatId, memberId, { role_in_chat: ChatParticipantRole.Member, } as never,);
      const ownerGated = `owner-gated-${Date.now()}`;
      registerCommand(ownerGated, () => ({ handled: true, }), {
        requiredRole: ChatParticipantRole.Owner,
        capabilities: ["read-chat",],
      },);

      const app = new Elysia({ name: "test-commands-scoped", },)
        .derive(() => ({ userId: memberId, userRole: "member", }))
        .use(commandsRoutes({ database: tdb.db, },),);

      const res = await app.handle(new Request(`http://localhost/api/commands?chatId=${chatId}`,),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as {
        data: { name: string; descriptionKey: string; requiredRole?: string }[];
        roleInChat?: string;
      };

      expect(body.roleInChat,).toBe("member",);
      const gated = body.data.find((entry,) => entry.name === ownerGated);
      expect(gated?.requiredRole,).toBe("owner",);
      const open = body.data.find((entry,) => entry.name === TEST_COMMAND);
      expect(open && "requiredRole" in open,).toBe(false,);

      // The chat-scoped map is a spread of the base entries, so the valve
      // advertisement must survive scoping. (Valved-command registered in
      // the unscoped test above; same afterEach prefix cleans it up.)
      const valved = "valved-cmd-scoped";
      registerCommand(valved, () => ({ handled: true, }), {
        capabilities: ["read-chat",],
        valves: t.Object({ format: t.Optional(t.String({ default: "concise", },),), },),
      },);

      const res2 = await app.handle(new Request(`http://localhost/api/commands?chatId=${chatId}`,),);
      const body2 = await res2.json() as {
        data: { name: string; valves?: { name: string; type?: unknown; default?: unknown }[] }[];
      };

      const scopedEntry = body2.data.find((cmd,) => cmd.name === valved);
      expect(scopedEntry?.valves,).toEqual([{ name: "format", type: "string", default: "concise", },],);
    } finally {
      await tdb.db.destroy();
    }
  });

  it("advertises valve summaries for commands that declare valves", async () => {
    const valved = `valved-cmd-${Date.now()}`;
    registerCommand(valved, () => ({ handled: true, }), {
      capabilities: ["read-chat",],
      valves: t.Object({
        style: t.Optional(t.Union([t.Literal("clear",), t.Literal("dramatic",),], { default: "clear", },),),
        count: t.Optional(t.Number({ default: 5, },),),
        note: t.Optional(t.String(),),
      },),
    },);

    const app = makeApp("user-1",);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      data: { name: string; valves?: { name: string; type: string; default?: unknown; enum?: string[] }[] }[];
    };

    const entry = body.data.find((cmd,) => cmd.name === valved);
    expect(entry?.valves,).toEqual([
      { name: "style", type: "clear|dramatic", default: "clear", enum: ["clear", "dramatic",], },
      { name: "count", type: "number", default: 5, },
      { name: "note", type: "string", },
    ],);
  });

  it("omits valves for commands that declare no valve schema", async () => {
    const app = makeApp("user-1",);
    const res = await app.handle(new Request("http://localhost/api/commands",),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: Record<string, unknown>[] };
    const entry = body.data.find((cmd,) => cmd.name === TEST_COMMAND);
    expect(entry !== undefined && "valves" in entry,).toBe(false,);
  });

  it("fails open to the unscoped list for an unknown chat", async () => {
    const tdb: TestDb = await createTestDb();
    try {
      const app = new Elysia({ name: "test-commands-unknown", },)
        .derive(() => ({ userId: "user-1", userRole: "member", }))
        .use(commandsRoutes({ database: tdb.db, },),);

      const res = await app.handle(new Request("http://localhost/api/commands?chatId=chat-missing",),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as { data: unknown[]; roleInChat?: string };
      expect(Array.isArray(body.data,),).toBe(true,);
      expect(body.roleInChat,).toBeUndefined();
    } finally {
      await tdb.db.destroy();
    }
  });
});
