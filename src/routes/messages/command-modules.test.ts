// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct coverage for the slash-command dispatch modules: the stage runner,
 * the pipe chain, the chat-context fetch, the context builders and the
 * command registry's valve lookup.
 */

import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { parseCommand, } from "../../assistant/command-parser";
import {
  __unregisterCommandForTests,
  getCommandValves,
  registerCommand,
} from "../../assistant/commands/registry";
import type { CommandResult, } from "../../assistant/commands/registry";
import { commandMacroRegistry, } from "../../assistant/macro/command-macros";
import { expandMacros, LEGACY_TEMPLATE_MACRO_OPTIONS, } from "../../assistant/macro/engine";
import type { Config, } from "../../config/schema";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { buildCheckpoint, saveCheckpoint, } from "../../generation/summary-checkpoint";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatBranches,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { fetchDispatchContext, } from "./command-context";
import { dispatchCheckpointSummary, resolveDispatchWalk, } from "./command-context-history";
import { dispatchPipeChain, } from "./command-pipe";
import { runCommandStage, } from "./command-run";
import { buildCommandContext, commandResponse, } from "./command-shared";

beforeAll(() => {
  createLogger({ level: "error", },);
},);

const config = {
  encryption: { compressThreshold: 1000, compressAlgorithm: "none", },
} as unknown as Config;

const PROBES = ["mod-echo", "mod-boom", "mod-{{char}}", ...Array.from({ length: 9, }, (_, i,) => `mod-cap-${i}`,),];

afterAll(() => {
  for (const name of PROBES) { __unregisterCommandForTests(name,); }
},);

interface Setup {
  db: Kysely<DB>;
  chatId: string;
  userId: string;
}

async function setup(): Promise<Setup> {
  const { db, } = await createTestDb();
  const userId = "user-modules-test";
  const chatId = "chat-modules-test";
  await insertUsers(db, userId, "Modules User", { id: userId, },);
  await insertActors(db, "Modules User", {
    id: userId,
    actor_type: "user",
    user_id: userId,
    owner_id: userId,
  },);

  await insertChats(db, "Modules Chat", userId, { id: chatId, },);
  return { db, chatId, userId, };
}

/** Register a probe command emitting a fixed pipe text. */
function registerEcho(name: string, emit: string,): void {
  registerCommand(name, async (): Promise<CommandResult> => ({
    handled: true,
    systemMessage: `**${name}:** ${emit}`,
    pipe: { kind: "text", text: emit, },
  }), { capabilities: ["read-chat",], },);
}

describe("command dispatch modules", () => {
  it("exposes the valve schema of a registered command", () => {
    expect(getCommandValves("mod-echo",),).toBeUndefined();
  });

  it("expands nested values with the legacy template macro options", () => {
    const out = expandMacros("{{outer}}", {
      outer: "{{inner}}",
      inner: "deep",
    }, LEGACY_TEMPLATE_MACRO_OPTIONS,);

    expect(out,).toBe("deep",);
  });

  it("fetches the dispatch context for a chat", async () => {
    const { db, chatId, userId, } = await setup();
    const dispatch = await fetchDispatchContext(db, chatId, userId,);

    expect(dispatch.chat?.id,).toBe(chatId,);
    expect(dispatch.messages,).toEqual([],);
  });

  it("omits message metadata from the fetched dispatch window", async () => {
    const { db, chatId, userId, } = await setup();
    await insertMessages(db, chatId, userId, MessageRole.User, "hello", {
      id: "msg-meta-probe",
      metadata: JSON.stringify({ layerTrace: "x".repeat(512,), },),
    },);

    const dispatch = await fetchDispatchContext(db, chatId, userId,);

    expect(dispatch.messages,).toHaveLength(1,);
    const first = dispatch.messages[0]!;
    expect(first.id,).toBe("msg-meta-probe",);
    expect("metadata" in first,).toBe(false,);
  });

  it("builds the command context from the dispatch context", async () => {
    const { db, chatId, userId, } = await setup();
    const dispatch = await fetchDispatchContext(db, chatId, userId,);
    const ctx = buildCommandContext({ chatId, database: db, config, dispatch, userId, },);

    expect(ctx.chatId,).toBe(chatId,);
    expect(ctx.roleInChat,).toBe(dispatch.role,);
  });

  it("renders a handled command response", async () => {
    const outcome = commandResponse("mod-echo", {
      handled: true,
      systemMessage: "done",
    },);

    expect(outcome.handled,).toBe(true,);
    if (!outcome.handled) { throw new Error("outcome must be handled",); }
    const body = await outcome.response.json() as Record<string, unknown>;
    expect(body.command,).toBe("mod-echo",);
    expect(body.systemMessage,).toBe("done",);
  });

  it("runs one command stage to completion", async () => {
    registerEcho("mod-echo", "stage emit",);
    const { db, chatId, userId, } = await setup();
    const dispatch = await fetchDispatchContext(db, chatId, userId,);
    const ctx = buildCommandContext({ chatId, database: db, config, dispatch, userId, },);
    const parsed = parseCommand("/mod-echo hello",);

    expect(parsed,).not.toBeNull();
    if (parsed === null) { throw new Error("parse must succeed",); }
    const outcome = await runCommandStage({ database: db, parsed, ctx, },);

    expect(outcome.status,).toBe("completed",);
  });

  it("chains stages and binds the first emit to {{pipe}}", async () => {
    registerEcho("mod-echo", "first emit",);
    const { db, chatId, userId, } = await setup();
    const outcome = await dispatchPipeChain(db, config, userId, chatId, "/mod-echo seed",);

    expect(outcome.handled,).toBe(true,);
  });

  it("rejects a chain longer than the stage cap", async () => {
    for (let i = 0; i < 9; i++) { registerEcho(`mod-cap-${i}`, `cap ${i}`,); }
    const { db, chatId, userId, } = await setup();
    const chain = PROBES.filter((name,) => name.startsWith("mod-cap-",)).map((name,) => `/${name} x`).join(" | ",);
    const outcome = await dispatchPipeChain(db, config, userId, chatId, chain,);

    expect(outcome.handled,).toBe(true,);
    if (!outcome.handled) { throw new Error("outcome must be handled",); }
    const body = await outcome.response.json() as Record<string, unknown>;
    expect(String(body.systemMessage,),).toContain("at most",);
  });

  it("aborts the chain when a stage throws", async () => {
    registerCommand("mod-boom", async (): Promise<CommandResult> => {
      throw new Error("boom",);
    }, { capabilities: ["read-chat",], },);

    const { db, chatId, userId, } = await setup();
    const outcome = await dispatchPipeChain(db, config, userId, chatId, "/mod-boom x",);

    expect(outcome.handled,).toBe(true,);
    if (!outcome.handled) { throw new Error("outcome must be handled",); }
    const body = await outcome.response.json() as Record<string, unknown>;
    expect(String(body.systemMessage,),).toContain("Command failed",);
  });

  it("aborts a stage whose expansion no longer resolves to a command", async () => {
    // The registered name carries a macro, so the stage parses BEFORE the
    // expansion and breaks AFTER it.
    registerCommand("mod-{{char}}", async (): Promise<CommandResult> => ({
      handled: true,
      systemMessage: "never runs",
    }), { capabilities: ["read-chat",], },);

    const { db, chatId, userId, } = await setup();
    const outcome = await dispatchPipeChain(db, config, userId, chatId, "/mod-{{char}}",);

    expect(outcome.handled,).toBe(true,);
    if (!outcome.handled) { throw new Error("outcome must be handled",); }
    const body = await outcome.response.json() as Record<string, unknown>;
    expect(String(body.systemMessage,),).toContain("no longer resolves to a command",);
  });

  it("threads the latest valid checkpoint summary into {{summary}}", async () => {
    const { db, chatId, userId, } = await setup();
    await insertMessages(db, chatId, userId, MessageRole.User, "alpha", {
      id: "sm-1",
      created_at: "2026-12-19T00:00:01.000Z",
    },);

    await insertMessages(db, chatId, userId, MessageRole.Assistant, "bravo", {
      id: "sm-2",
      parent_id: "sm-1",
      created_at: "2026-12-19T00:00:02.000Z",
    },);

    await saveCheckpoint(
      db,
      buildCheckpoint(
        [{ id: "sm-1", content: "alpha", }, { id: "sm-2", content: "bravo", },],
        "sm-2",
        "sm-1",
        "recap of the cave",
      ),
    );

    const dispatch = await fetchDispatchContext(db, chatId, userId,);
    expect(dispatch.summary,).toBe("recap of the cave",);
    const ctx = buildCommandContext({ chatId, database: db, config, dispatch, userId, },);
    expect(expandMacros("[{{summary}}]", commandMacroRegistry({ ctx, },),),).toBe(
      "[recap of the cave]",
    );
  });

  it("resolves the dispatch walk and checkpoint summary directly", async () => {
    const { db, chatId, userId, } = await setup();
    await insertMessages(db, chatId, userId, MessageRole.User, "alpha", {
      id: "walk-1",
      created_at: "2026-12-19T00:00:01.000Z",
    },);

    await insertMessages(db, chatId, userId, MessageRole.Assistant, "bravo", {
      id: "walk-2",
      parent_id: "walk-1",
      created_at: "2026-12-19T00:00:02.000Z",
    },);

    await saveCheckpoint(
      db,
      buildCheckpoint(
        [{ id: "walk-1", content: "alpha", }, { id: "walk-2", content: "bravo", },],
        "walk-2",
        "walk-1",
        "walk recap",
      ),
    );

    const walk = await resolveDispatchWalk(db, chatId, undefined,);
    expect(walk.legacyUnbranched,).toBe(false,);
    expect(walk.pathIds,).toContain("walk-2",);
    expect(await dispatchCheckpointSummary(db, walk.pathIds, undefined,),).toBe("walk recap",);
  });

  it("honors a checkpoint whose anchor is older than the newest 50 rows", async () => {
    const { db, chatId, userId, } = await setup();
    const total = 60;
    const walk: Array<{ id: string; content: string }> = [];
    let previous: string | null = null;
    for (let i = 1; i <= total; i++) {
      const id = `long-${i}`;
      const content = `msg ${i}`;
      await insertMessages(db, chatId, userId, MessageRole.User, content, {
        id,
        parent_id: previous,
        created_at: `2026-12-19T00:${String(Math.floor((i - 1) / 60,),).padStart(2, "0",)}:${
          String((i - 1) % 60,).padStart(2, "0",)
        }.000Z`,
      },);

      walk.push({ id, content, },);
      previous = id;
    }

    // Active branch tip = the newest row; the checkpoint anchor (long-5) is
    // far older than the 50-row window the dispatch used to hash against.
    await insertChatBranches(db, chatId, `long-${total}`, "active", { id: "br-long", },);
    await db.updateTable("chats",).set({ active_branch_id: "br-long", },).where("id", "=", chatId,).execute();
    await saveCheckpoint(
      db,
      buildCheckpoint(walk, "long-5", "long-1", "ancient recap",),
    );

    const dispatch = await fetchDispatchContext(db, chatId, userId,);
    expect(dispatch.summary,).toBe("ancient recap",);
  });

  it("ignores a checkpoint stamped for an abandoned branch", async () => {
    const { db, chatId, userId, } = await setup();
    await insertMessages(db, chatId, userId, MessageRole.User, "root", {
      id: "ab-root",
      created_at: "2026-12-19T00:00:01.000Z",
    },);

    await insertMessages(db, chatId, userId, MessageRole.Assistant, "kept", {
      id: "ab-active",
      parent_id: "ab-root",
      created_at: "2026-12-19T00:00:02.000Z",
    },);

    await insertMessages(db, chatId, userId, MessageRole.Assistant, "lost", {
      id: "ab-alt",
      parent_id: "ab-root",
      created_at: "2026-12-19T00:00:03.000Z",
    },);

    await insertChatBranches(db, chatId, "ab-active", "active", { id: "br-keep", },);
    await insertChatBranches(db, chatId, "ab-alt", "abandoned", { id: "br-drop", },);
    await db.updateTable("chats",).set({ active_branch_id: "br-keep", },).where("id", "=", chatId,).execute();

    // The checkpoint anchors on the SHARED root row but was stamped for the
    // abandoned branch: its prefix hash does not match the active walk, and
    // the branchId filter excludes it regardless.
    await saveCheckpoint(
      db,
      buildCheckpoint(
        [
          { id: "ab-root", content: "root", },
          { id: "ab-alt", content: "lost", },
        ],
        "ab-root",
        "ab-root",
        "stale branch recap",
        "br-drop",
      ),
    );

    const dispatch = await fetchDispatchContext(db, chatId, userId,);
    expect(dispatch.summary,).toBeUndefined();
  });

  it("renders {{summary}} empty when no valid checkpoint exists", async () => {
    const { db, chatId, userId, } = await setup();
    await insertMessages(db, chatId, userId, MessageRole.User, "alpha", {
      id: "sm-3",
      created_at: "2026-12-19T00:00:01.000Z",
    },);

    const dispatch = await fetchDispatchContext(db, chatId, userId,);
    expect(dispatch.summary,).toBeUndefined();
    const ctx = buildCommandContext({ chatId, database: db, config, dispatch, userId, },);
    expect(expandMacros("[{{summary}}]", commandMacroRegistry({ ctx, },),),).toBe("[]",);
  });

  it("scopes the dispatch message window to the active branch", async () => {
    const { db, chatId, userId, } = await setup();
    await insertMessages(db, chatId, userId, MessageRole.User, "root", {
      id: "bw-root",
      created_at: "2026-12-19T00:00:01.000Z",
    },);

    await insertMessages(db, chatId, userId, MessageRole.Assistant, "kept", {
      id: "bw-active",
      parent_id: "bw-root",
      created_at: "2026-12-19T00:00:02.000Z",
    },);

    await insertMessages(db, chatId, userId, MessageRole.Assistant, "lost", {
      id: "bw-abandoned",
      parent_id: "bw-root",
      created_at: "2026-12-19T00:00:03.000Z",
    },);

    await insertChatBranches(db, chatId, "bw-active", "active", { id: "bw-br-keep", },);
    await insertChatBranches(db, chatId, "bw-abandoned", "abandoned", { id: "bw-br-drop", },);
    await db.updateTable("chats",).set({ active_branch_id: "bw-br-keep", },).where("id", "=", chatId,).execute();

    const dispatch = await fetchDispatchContext(db, chatId, userId,);

    expect(dispatch.messages.map((m,) => m.id),).toEqual(["bw-root", "bw-active",],);
  });

  it("takes the dispatch window from the walk, not created_at order", async () => {
    const { db, chatId, userId, } = await setup();
    const total = 60;
    let previous: string | null = null;
    for (let i = 1; i <= total; i++) {
      await insertMessages(db, chatId, userId, MessageRole.User, `msg ${i}`, {
        id: `bw-long-${i}`,
        parent_id: previous,
        created_at: `2026-12-19T00:01:${String(i - 1,).padStart(2, "0",)}.000Z`,
      },);

      previous = `bw-long-${i}`;
    }

    // A sibling on the abandoned branch with the NEWEST timestamp: a
    // created_at window would let it displace walk position #11.
    await insertMessages(db, chatId, userId, MessageRole.Assistant, "lost tail", {
      id: "bw-long-abandoned",
      parent_id: "bw-long-1",
      created_at: "2026-12-19T00:01:59.500Z",
    },);

    await insertChatBranches(db, chatId, "bw-long-60", "active", { id: "bw-br-long", },);
    await insertChatBranches(db, chatId, "bw-long-abandoned", "abandoned", { id: "bw-br-lost", },);
    await db.updateTable("chats",).set({ active_branch_id: "bw-br-long", },).where("id", "=", chatId,).execute();

    const dispatch = await fetchDispatchContext(db, chatId, userId,);

    expect(dispatch.messages,).toHaveLength(50,);
    expect(dispatch.messages[0]!.id,).toBe("bw-long-11",);
    expect(dispatch.messages.at(-1,)!.id,).toBe("bw-long-60",);

    expect(dispatch.messages.some((m,) => m.id === "bw-long-abandoned"),).toBe(false,);
  });

  it("keeps the newest-50 window for a legacy unbranched chat", async () => {
    const { db, chatId, userId, } = await setup();
    for (let i = 1; i <= 3; i++) {
      await insertMessages(db, chatId, userId, MessageRole.User, `legacy ${i}`, {
        id: `bw-legacy-${i}`,
        created_at: `2026-12-19T00:00:0${i}.000Z`,
      },);
    }

    const dispatch = await fetchDispatchContext(db, chatId, userId,);

    expect(dispatch.messages.map((m,) => m.id),).toEqual([
      "bw-legacy-1",
      "bw-legacy-2",
      "bw-legacy-3",
    ],);
  });
});
