// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/harness` command tests (TASK-harness-production-dispatch-path-runturn-caller-tasktype-mem):
 * the production caller of the outbound ACP stack.
 *
 * Resource contract: ONE in-memory migrated DB per test (its own
 * user/actor/chat ids), the process-shared admin-settings store and the
 * process-shared runtime singleton (both seeded and reset around every test),
 * in-memory fake adapters. No child process, no ports, no cross-test state.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { type HarnessAcpConfig, } from "../../config/schema/harness";
import { resetDatabaseSingleton, } from "../../db/index";
import {
  initHarnessAdminSettings,
  resetHarnessAdminSettings,
} from "../../integrations/harness/admin-settings";
import { fakeFactory, } from "../../integrations/harness/fakes";
import { initHarnessRuntime, resetHarnessRuntime, } from "../../integrations/harness/runtime";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { type CommandContext, getCommand, } from "./registry";
import "./harness-turn";

import { getBuffer, removeBuffer, } from "../../generation/stream-buffer";
import type { HarnessAdapterFactory, } from "../../integrations/harness/adapter-types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * `/harness` command tests (TASK-harness-production-dispatch-path-runturn-caller-tasktype-mem):
 * the production caller of the outbound ACP stack.
 *
 * Resource contract: ONE in-memory migrated DB per test (its own
 * user/actor/chat ids), the process-shared admin-settings store and the
 * in-memory fake adapters. No child process, no ports, no cross-test state.
 */

let userId: string;
let chatId: string;
let tag = "";
let idCounter = 0;

let fixture: TestDb;

/** The ACP config the admin store and the runtime are seeded with. */
function acpConfig(): HarnessAcpConfig {
  return {
    enabled: true,
    profiles: [{
      name: "omp",
      command: ["omp",],
      fs: false,
      tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
      tosGrayzoneAcknowledged: true,
    },],
  };
}

/** The command context of the calling admin. */
function context(): CommandContext {
  return {
    chatId,
    db: fixture.db,
    userId,
    userRole: "solo",
    roleInChat: "owner",
  };
}

/** Wait until the background turn signals its stream buffer done. */
async function waitForBufferDone(chatId: string,): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 2_000) {
    if (getBuffer(chatId,)?.isDone) { return; }
    await new Promise((resolve,) => setTimeout(resolve, 5,));
  }

  throw new Error(`harness turn for ${chatId} did not finish`,);
}

const testConfig = {
  encryption: { compressThreshold: 1000, compressAlgorithm: "none", },
} as unknown as NonNullable<CommandContext["config"]>;

beforeEach(async () => {
  tag = `c${++idCounter}`;
  userId = `user-harness-command-${tag}`;
  chatId = `chat-harness-command-${tag}`;
  fixture = await createTestDb();
  initHarnessAdminSettings(acpConfig(),);

  await fixture.db.insertInto("users",).values({
    id: userId,
    username: `harness-command-${tag}`,
    display_name: "Harness Command",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(fixture.db, "Harness Command", {
    // The caller's personal actor shares the user's id (the chat layer
    // addresses the caller by that id, so the rows it writes must find it).
    id: userId,
    actor_type: "user",
    agent_type: "none",
    user_id: userId,
    owner_id: userId,
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  await fixture.db.insertInto("chats",).values({
    id: chatId,
    name: "Harness Command",
    type: "direct",
    mode: "direct",
    created_by: userId,
    max_turns: null,
  } as never,).execute();
},);

afterEach(async () => {
  removeBuffer(chatId,);
  resetHarnessRuntime();
  resetHarnessAdminSettings();
  // The dispatch path builds the runtime facade via getDatabase(), which
  // materializes the process-global production singleton on an empty test
  // file DB; without this reset every later suite's quota path resolves that
  // unmigrated handle and fails with "no such table: assistant_quota_usage".
  await resetDatabaseSingleton();
  await destroyTestDb(fixture,);
},);

describe("/harness", () => {
  it("runs the turn through the composed runtime and answers in the chat", async () => {
    const { factory, logs, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "the answer", }, },);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(["omp", "do", "the", "thing",], context(),);

    expect(result?.handled,).toBe(true,);
    expect(result?.action,).toBe("harness-turn-started",);
    expect(result?.actionPayload,).toMatchObject({ chatId, },);
    await waitForBufferDone(chatId,);
    expect(logs.get("omp",)?.prompts,).toEqual(["do the thing",],);

    const rows = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.role,).toBe("assistant",);
  });

  it("attributes the answer to the chat's character when there is one", async () => {
    const characterId = `actor-harness-command-character-${tag}`;
    await insertActors(fixture.db, "Oracle", {
      id: characterId,
      actor_type: "character",
      agent_type: "ai",
      owner_id: userId,
      settings: "{}",
      import_spec: "raw",
      data_source_format: "json",
      data_raw: null,
    } as never,);

    const { factory, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "the answer", }, },);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(["omp", "do", "the", "thing",], {
      ...context(),
      currentCharacter: { id: characterId, name: "Oracle", },
    },);

    expect(result?.handled,).toBe(true,);
    await waitForBufferDone(chatId,);
    const rows = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.actor_id,).toBe(characterId,);
  });

  it("explains that the harness is off when no runtime is composed", async () => {
    const result = await getCommand("harness",)?.(["omp", "hello",], context(),);

    expect(result?.handled,).toBe(true,);
    expect(result?.systemMessage,).toContain("Harness unavailable",);
  });

  it("shows the usage with the configured profiles when the prompt is missing", async () => {
    const { factory, } = fakeFactory({ omp: { models: ["zai/flash",], }, },);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.([], context(),);

    expect(result?.handled,).toBe(true,);
    expect(result?.systemMessage,).toContain("/harness <profile> <prompt>",);
    expect(result?.systemMessage,).toContain("omp",);
  });

  it("refuses a caller who is not an admin", async () => {
    const { factory, } = fakeFactory({ omp: { models: ["zai/flash",], }, },);
    initHarnessRuntime(acpConfig(), factory,);

    await fixture.db.updateTable("users",).set({ role: "user", },).where("id", "=", userId,).execute();

    const result = await getCommand("harness",)?.(
      ["omp", "hello",],
      { ...context(), userRole: "user", },
    );

    expect(result?.handled,).toBe(true,);
    expect(result?.systemMessage,).toContain("role_denied",);
    const rows = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(rows,).toHaveLength(0,);
  });

  it("passes a configured model override and priority into dispatch", async () => {
    const { factory, logs, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "ok", }, },);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(
      ["--model", "zai/flash", "--priority", "2", "omp", "go",],
      context(),
    );

    expect(result?.systemMessage,).toContain("Harness turn started",);
    await waitForBufferDone(chatId,);
    expect(logs.get("omp",)?.setModels,).toEqual(["zai/flash",],);
  });

  it("refuses an unconfigured model without dispatching", async () => {
    const { factory, logs, } = fakeFactory({ omp: { models: ["zai/flash",], }, },);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(
      ["--model", "zai/ghost", "omp", "go",],
      context(),
    );

    expect(result?.systemMessage,).toContain("model_not_allowed",);
    expect(logs.get("omp",)?.prompts ?? [],).toEqual([],);
  });

  it("passes a requested effort level into dispatch", async () => {
    const { factory, logs, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "ok", }, },);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(
      ["--effort", "high", "omp", "go",],
      context(),
    );

    expect(result?.handled,).toBe(true,);
    await waitForBufferDone(chatId,);
    expect(logs.get("omp",)?.efforts,).toEqual(["high",],);
  });

  it("refuses an unknown effort level without dispatching", async () => {
    const { factory, logs, } = fakeFactory({ omp: { models: ["zai/flash",], }, },);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(
      ["--effort", "extreme", "omp", "go",],
      context(),
    );

    expect(result?.systemMessage,).toContain("invalid_effort",);
    expect(logs.get("omp",)?.prompts ?? [],).toEqual([],);
  });

  it("acknowledges promptly, then persists rows before pushing frames", async () => {
    const gate = Promise.withResolvers<void>();
    const { factory: baseFactory, logs, } = fakeFactory({
      omp: { models: ["zai/flash",], reply: "the answer", },
    },);

    const factory: HarnessAdapterFactory = async (profile, command, options,) => {
      const adapter = await baseFactory(profile, command, options,);
      return {
        ...adapter,
        async prompt(prompt: string,) {
          await gate.promise;
          return await adapter.prompt(prompt,);
        },
      };
    };

    initHarnessRuntime(acpConfig(), factory,);
    const result = await getCommand("harness",)?.(["omp", "do", "the", "thing",], context(),);

    expect(result?.action,).toBe("harness-turn-started",);
    const turnId = (result?.actionPayload as { turnId?: unknown } | null)?.turnId;
    expect(typeof turnId,).toBe("string",);
    expect(logs.get("omp",)?.prompts ?? [],).toEqual([],);
    const rowsBefore = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(rowsBefore,).toHaveLength(0,);

    const buffer = getBuffer(chatId,);
    expect(buffer,).toBeDefined();
    expect(buffer!.isDone,).toBe(false,);
    let rowAtFirstChunk: Promise<string | undefined> | undefined;
    buffer!.subscribe((event,) => {
      if (rowAtFirstChunk === undefined && event.type === "harness-chunk") {
        rowAtFirstChunk = fixture.db
          .selectFrom("messages",)
          .select("role",)
          .where("chat_id", "=", chatId,)
          .where("role", "=", "assistant",)
          .executeTakeFirst()
          .then((row,) => row?.role);
      }
    },);

    gate.resolve();
    await waitForBufferDone(chatId,);

    // The turn-started frame rides first so a Stop action can cancel by id;
    // transcript frames follow only after the rows are persisted.
    const frames = buffer!.replay().map((event,) => event.type);
    expect(frames[0],).toBe("harness-turn-started",);
    expect(frames.indexOf("harness-chunk",),).toBeGreaterThan(0,);
    expect(frames[frames.length - 1],).toBe("harness-turn-end",);
    expect(rowAtFirstChunk,).toBeDefined();
    expect(await rowAtFirstChunk!,).toBe("assistant",);
    expect(logs.get("omp",)?.prompts,).toEqual(["do the thing",],);

    const rows = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(rows.some((row,) => row.role === "assistant"),).toBe(true,);
  });

  it("reports an unknown profile synchronously without starting a turn", async () => {
    const { factory, } = fakeFactory({},);
    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(["ghost", "hello",], context(),);

    expect(result?.systemMessage,).toContain("profile_unknown",);
    expect(getBuffer(chatId,),).toBeUndefined();
  });

  it("persists a background failure and ends the stream with a failed turn-end frame", async () => {
    const { factory, } = fakeFactory({
      omp: { models: ["zai/flash",], failPrompt: "prompt", },
    },);

    initHarnessRuntime(acpConfig(), factory,);

    const result = await getCommand("harness",)?.(
      ["omp", "do", "the", "thing",],
      { ...context(), config: testConfig, },
    );

    expect(result?.action,).toBe("harness-turn-started",);
    await waitForBufferDone(chatId,);

    const frames = getBuffer(chatId,)!.replay();
    const endFrame = frames[frames.length - 1];
    expect(endFrame?.type,).toBe("harness-turn-end",);
    const payload = JSON.parse(endFrame!.html,) as { status?: string; stopReason?: string };
    expect(payload.status,).toBe("failed",);

    const rows = await fixture.db.selectFrom("messages",).selectAll().where("chat_id", "=", chatId,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.role,).toBe("system",);
    expect(rows[0]?.content,).toContain("Harness",);
  });
});
