// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Routes/messages command dispatch tests.
 *
 * Covers dispatchCommand end-to-end against a migrated test DB (handler
 * execution, system-message persistence, unhandled passthrough) plus the
 * shared chat-context helpers used by both the slash and GM tool paths.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { parseCommand, } from "../../assistant/command-parser";
import { __unregisterCommandForTests, registerCommand, } from "../../assistant/commands/registry";
import type { Config, } from "../../config/schema";
import type { HarnessAcpConfig, } from "../../config/schema/harness";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { getBuffer, removeBuffer, } from "../../generation/stream-buffer";
import { resetExecLogPath, setExecLogPath, } from "../../harness/exec-log";
import { type HarnessAdapterFactory, type ThreadSpawnScope, } from "../../integrations/harness/adapter-types";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import { fakeFactory, } from "../../integrations/harness/fakes";
import type { RepoAccessPrincipal, } from "../../integrations/harness/repo-access/principal-scope";
import { initHarnessRuntime, resetHarnessRuntime, } from "../../integrations/harness/runtime";
import { createLogger, } from "../../logger";
import { getLogger, type Logger, setGlobalLogger, } from "../../logger";
import { principalKind, } from "../../middleware/principal-kind";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { dispatchCommand, } from "./command";
import { commandActiveChat, fetchChatAndRole, } from "./command-context";

beforeAll(() => {
  createLogger({ level: "error", },);
},);

const config = {
  encryption: { compressThreshold: 1000, compressAlgorithm: "none", },
} as unknown as Config;

interface Setup {
  db: Kysely<DB>;
  chatId: string;
  userId: string;
}

async function setup(): Promise<Setup> {
  const { db, } = await createTestDb();
  const userId = "user-cmd-test";
  const chatId = "chat-cmd-test";
  await insertUsers(db, userId, "Cmd User", { id: userId, },);
  await insertActors(db, "Cmd User", {
    id: userId,
    actor_type: "user",
    user_id: userId,
    owner_id: userId,
  },);

  await insertChats(db, "Cmd Chat", userId, { id: chatId, },);
  return { db, chatId, userId, };
}

/** Wait until a background `/harness` turn signals its stream buffer done. */
async function waitForHarnessTurn(chatId: string,): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 2_000) {
    if (getBuffer(chatId,)?.isDone) { return; }
    await new Promise((resolve,) => setTimeout(resolve, 5,));
  }

  throw new Error(`harness turn for ${chatId} did not finish`,);
}

describe("fetchChatAndRole", () => {
  it("returns the chat row and defaults the role to member", async () => {
    const { db, chatId, userId, } = await setup();
    const { chat, role, currentCharacter, } = await fetchChatAndRole(db, chatId, userId,);
    expect(chat?.id,).toBe(chatId,);
    expect(chat?.gm_config,).toBeNull();
    expect(role,).toBe("member",);
    // No participant row → no impersonation → no currentCharacter.
    expect(currentCharacter,).toBeUndefined();
  });

  it("returns the impersonated actor as currentCharacter", async () => {
    const { db, chatId, userId, } = await setup();
    const charId = await insertActors(db, "Iria", { actor_type: "character", owner_id: userId, },);
    await insertChatParticipants(db, chatId, userId, { impersonate_actor_id: charId, },);

    const { currentCharacter, } = await fetchChatAndRole(db, chatId, userId,);
    expect(currentCharacter,).toEqual({ id: charId, name: "Iria", },);
  });

  it("returns undefined chat for an unknown chat id", async () => {
    const { db, userId, } = await setup();
    const { chat, role, } = await fetchChatAndRole(db, "chat-missing", userId,);
    expect(chat,).toBeUndefined();
    expect(role,).toBe("member",);
  });
});

describe("commandActiveChat", () => {
  it("maps a chat row with null mode/type/world to undefined fields", () => {
    const active = commandActiveChat({
      id: "c1",
      mode: null,
      type: null,
      gm_config: null,
      world_id: null,
    },);

    expect(active,).toEqual({ id: "c1", mode: undefined, type: undefined, worldId: undefined, },);
  });

  it("returns undefined for a missing chat row", () => {
    expect(commandActiveChat(undefined,),).toBeUndefined();
  });
});

describe("dispatchCommand", () => {
  afterEach(() => {
    __unregisterCommandForTests("guard-denied-probe",);
    resetHarnessRuntime();
    resetHarnessAdminSettings();
  },);

  it("handles a slash command and persists its system message", async () => {
    const { db, chatId, userId, } = await setup();
    const outcome = await dispatchCommand(db, config, userId, chatId, "/narrate The sky darkens.",);
    expect(outcome.handled,).toBe(true,);
    const row = await db
      .selectFrom("messages",)
      .select(["role", "content",],)
      .where("chat_id", "=", chatId,)
      .where("role", "=", MessageRole.System as never,)
      .orderBy("created_at", "desc",)
      .executeTakeFirst();

    expect(row?.content,).toContain("The sky darkens.",);
  });

  it("returns handled:false for content that is not a command", async () => {
    const { db, chatId, userId, } = await setup();
    const outcome = await dispatchCommand(db, config, userId, chatId, "just talking",);
    expect(outcome.handled,).toBe(false,);
  });

  it("returns handled:false for an unregistered command name", async () => {
    const { db, chatId, userId, } = await setup();
    const outcome = await dispatchCommand(db, config, userId, chatId, "/definitely-not-a-command",);
    expect(outcome.handled,).toBe(false,);
  });

  it("denies a command the capability guard rejects, without running the handler", async () => {
    let handlerRan = false;
    // A capability the caller's privileges do not cover: the guard denies it,
    // so the handler must never run.
    registerCommand("guard-denied-probe", async () => {
      handlerRan = true;
      return { handled: true, systemMessage: "probe-ran", };
    }, { capabilities: ["admin-only",], },);

    const { db, chatId, userId, } = await setup();
    const outcome = await dispatchCommand(db, config, userId, chatId, "/guard-denied-probe",);

    expect(outcome.handled,).toBe(true,);
    expect(handlerRan,).toBe(false,);
    if (!outcome.handled) { throw new Error("the denial must be handled",); }
    const body = await outcome.response.json() as Record<string, unknown>;
    expect(body.command,).toBe("guard-denied-probe",);
    expect(String(body.systemMessage,),).toContain("Permission denied",);
    expect(body.action,).toBeNull();
    expect(body.actionPayload,).toBeNull();
  });

  it("threads a server-issued principal into the command context", async () => {
    const principal: RepoAccessPrincipal = {
      kind: principalKind("internal-service",),
      userId: "sys-1",
      credentialId: "cred-1",
    };

    let seen: RepoAccessPrincipal | undefined;
    registerCommand("principal-probe", async (_args, ctx,) => {
      seen = ctx.principal;
      return { handled: true, systemMessage: "probe-ran", };
    }, { capabilities: ["read-chat",], },);

    try {
      const { db, chatId, userId, } = await setup();
      const outcome = await dispatchCommand(db, config, userId, chatId, "/principal-probe", { principal, },);
      expect(outcome.handled,).toBe(true,);
      expect(seen,).toBe(principal,);
    } finally {
      __unregisterCommandForTests("principal-probe",);
    }
  });

  it("routes a natural-language picture request to /avatar with the character bound", async () => {
    const { db, chatId, userId, } = await setup();
    const charId = await insertActors(db, "Elara", { actor_type: "character", owner_id: userId, },);
    await insertChatParticipants(db, chatId, userId, { impersonate_actor_id: charId, },);

    const outcome = await dispatchCommand(db, config, userId, chatId, "picture of Elara in the moonlit library",);
    expect(outcome.handled,).toBe(true,);
    if (!outcome.handled) { throw new Error("the picture request must be handled",); }
    const body = await outcome.response.json() as Record<string, unknown>;
    expect(body.command,).toBe("avatar",);
    expect(body.action,).toBe("generate-image",);
    const payload = body.actionPayload as { prompt: string; bindActorAvatar: string };
    expect(payload.bindActorAvatar,).toBe(charId,);
    expect(payload.prompt,).toContain("Elara",);
  });

  it("reaches /harness for a Member impersonating a character with the caller identity", async () => {
    const { db, chatId, userId, } = await setup();
    const charId = await insertActors(db, "Harness Iria", { actor_type: "character", owner_id: userId, },);
    await insertChatParticipants(db, chatId, userId, {
      role_in_chat: "member",
      impersonate_actor_id: charId,
    },);

    const acp: HarnessAcpConfig = {
      enabled: true,
      profiles: [{
        name: "omp",
        command: ["omp",],
        fs: false,
        tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
        tosGrayzoneAcknowledged: true,
      },],
    };

    initHarnessAdminSettings(acp,);
    const { factory: base, logs, } = fakeFactory({ omp: { models: ["zai/flash",], reply: "the answer", }, },);
    let scope: ThreadSpawnScope | undefined;
    const factory: HarnessAdapterFactory = (profile, command, options,) => {
      if (options?.thread) { scope = options.thread; }
      return base(profile, command, options,);
    };

    initHarnessRuntime(acp, factory,);

    // A non-admin's thread dir lives under the instance dir; keep it in the
    // in-repo scratch root and restore the env even if the dispatch fails.
    const dir = mkdtempSync(join(appTmpRoot("harness",), "command-thread-",),);
    const previousState = process.env.LOOP_LORE_STATE_DIR;
    const previousInstance = process.env.LOOP_LORE_INSTANCE;
    process.env.LOOP_LORE_STATE_DIR = dir;
    process.env.LOOP_LORE_INSTANCE = "command-thread";
    // The guard's sandbox derives its FS scope from config; point both the
    // log dir and the exec log at the scratch dir.
    const harnessConfig = {
      ...config,
      assets: { uploadDir: dir, },
      logging: { jsonlPath: join(dir, "guard.jsonl",), },
    } as unknown as Config;

    setExecLogPath(join(dir, "executions.jsonl",),);

    try {
      const outcome = await dispatchCommand(db, harnessConfig, userId, chatId, "/harness omp do the thing",);

      expect(outcome.handled,).toBe(true,);
      if (!outcome.handled) { throw new Error("the harness command must be handled",); }
      const body = await outcome.response.json() as Record<string, unknown>;
      expect(body.action,).toBe("harness-turn-started",);
      expect(typeof (body.actionPayload as { turnId?: unknown }).turnId,).toBe("string",);
      await waitForHarnessTurn(chatId,);

      expect(logs.get("omp",)?.prompts,).toEqual(["do the thing",],);
      expect(scope?.userId,).toBe(userId,);
      expect(scope?.threadId,).toBe(`${userId}:${chatId}:${charId}`,);

      const rows = await db
        .selectFrom("messages",)
        .select(["role", "actor_id",],)
        .where("chat_id", "=", chatId,)
        .execute();

      expect(rows.some((row,) => row.role === MessageRole.Assistant && row.actor_id === charId),).toBe(true,);
    } finally {
      removeBuffer(chatId,);
      if (previousState === undefined) { delete process.env.LOOP_LORE_STATE_DIR; }
      else {
        process.env.LOOP_LORE_STATE_DIR = previousState;
      }

      if (previousInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
      else {
        process.env.LOOP_LORE_INSTANCE = previousInstance;
      }

      resetExecLogPath();
      rmSync(dir, { recursive: true, force: true, },);
    }
  });

  it("fills the next step of an active workflow run and persists it", async () => {
    const { db, userId, } = await setup();
    const chatId = "chat-cmd-workflow-session";
    await insertChats(db, "Workflow Chat", userId, { id: chatId, },);
    const workflowConfig = {
      ...config,
      templates: {
        workflows: {
          workflows: {
            "story-steps": {
              id: "story-steps",
              name: "Story steps",
              intent: { type: "generate", target: "character", },
              entityType: "character",
              steps: [
                { id: "premise", name: "Premise", type: "text", formatTemplate: "{value}", },
              ],
              dispatch: { backend: "assistant-create", target: "/create character", payloadTemplate: {}, },
            },
          },
        },
      },
    } as unknown as Config;

    // The trigger opens the run; the next plain message fills its first step.
    const started = await dispatchCommand(db, workflowConfig, userId, chatId, "make a character",);
    expect(started.handled,).toBe(true,);

    const filled = await dispatchCommand(
      db,
      workflowConfig,
      userId,
      chatId,
      "A lighthouse keeper who cannot leave the sea.",
    );

    expect(filled.handled,).toBe(true,);

    if (!filled.handled) { throw new Error("the step fill must be handled",); }
    const body = await filled.response.json() as Record<string, unknown>;
    expect(body.command,).toBe("workflow",);
    expect(body.action,).toBe("workflow-progress",);

    const row = await db
      .selectFrom("workflow_sessions",)
      .select(["workflow_id", "step_values",],)
      .where("chat_id", "=", chatId,)
      .executeTakeFirst();

    expect(row?.workflow_id,).toBe("story-steps",);
    expect(row?.step_values,).toContain("lighthouse keeper",);
  });

  it("reports a macro expansion that no longer resolves to a command", async () => {
    let handlerRan = false;
    // The command name carries a macro: after expansion the name matches no
    // registration, so the dispatcher must report the failure.
    registerCommand("probe{{user}}", async () => {
      handlerRan = true;
      return { handled: true, systemMessage: "probe-ran", };
    }, { capabilities: ["read-chat",], available: false, },);

    try {
      const { db, chatId, userId, } = await setup();
      const outcome = await dispatchCommand(db, config, userId, chatId, "/probe{{user}} hello",);

      expect(outcome.handled,).toBe(true,);
      expect(handlerRan,).toBe(false,);
      if (!outcome.handled) { throw new Error("the invalid expansion must be handled",); }
      const body = await outcome.response.json() as Record<string, unknown>;
      expect(String(body.systemMessage,),).toContain("no longer resolves to a command",);
    } finally {
      __unregisterCommandForTests("probe{{user}}",);
    }
  });

  it("keeps make a character on the entity-spec workflow path", async () => {
    const { db, userId, } = await setup();
    const chatId = "chat-cmd-entity-workflow";
    await insertChats(db, "Entity Chat", userId, { id: chatId, },);
    const workflowConfig = {
      ...config,
      templates: {
        workflows: {
          workflows: {
            "entity-character": {
              id: "entity-character",
              name: "Entity character",
              intent: { type: "generate", target: "character", },
              entityType: "character",
              steps: [],
              dispatch: { backend: "assistant-create", target: "/create character", payloadTemplate: {}, },
            },
          },
        },
      },
    } as unknown as Config;

    const outcome = await dispatchCommand(db, workflowConfig, userId, chatId, "make a character",);
    expect(outcome.handled,).toBe(true,);
    if (!outcome.handled) { throw new Error("the entity request must be handled",); }
    const body = await outcome.response.json() as Record<string, unknown>;
    expect(body.command,).toBe("workflow",);
    expect(body.action,).toBe("workflow-preview",);
    const payload = body.actionPayload as { workflowId: string };
    expect(payload.workflowId,).toBe("entity-character",);
  });
});

describe("invocation audit", () => {
  interface AuditEntry {
    level: string;
    message: string;
    meta?: Record<string, unknown>;
  }

  const entries: AuditEntry[] = [];
  let priorLogger: Logger | undefined;

  /** Capture-only logger implementing the full Logger interface (the spread
   * of a class instance drops prototype methods like trace, which
   * parseCommand's internal logging calls). */
  class AuditCaptureLogger implements Logger {
    trace(message: string, meta?: Record<string, unknown>,): void {
      entries.push({ level: "trace", message, meta, },);
    }
    debug(message: string, meta?: Record<string, unknown>,): void {
      entries.push({ level: "debug", message, meta, },);
    }
    info(message: string, meta?: Record<string, unknown>,): void {
      entries.push({ level: "info", message, meta, },);
    }
    warn(message: string, meta?: Record<string, unknown>,): void {
      entries.push({ level: "warn", message, meta, },);
    }
    error(message: string, error?: Error, meta?: Record<string, unknown>,): void {
      entries.push({ level: "error", message, meta: { ...meta, error: error?.message, }, },);
    }
    fatal(message: string, error?: Error, meta?: Record<string, unknown>,): void {
      entries.push({ level: "fatal", message, meta: { ...meta, error: error?.message, }, },);
    }
    child(): Logger {
      return this;
    }
    addTransport(): void {}
    setBindings(): void {}
    setLevel(): void {}
    flush(): Promise<void> {
      return Promise.resolve();
    }
  }

  afterAll(() => {
    if (priorLogger) { setGlobalLogger(priorLogger,); }
  },);

  /** Swap in the capture logger (entries reset per test). */
  function captureAudit(): void {
    entries.length = 0;
    priorLogger = getLogger();
    setGlobalLogger(new AuditCaptureLogger(),);
  }

  function auditEvents(): Array<Record<string, unknown>> {
    return entries
      .filter((e,) => e.meta?.event === "assistant_command_invoked")
      .map((e,) => e.meta!);
  }

  it("emits one structured event with command, user, args, and a stable hash", async () => {
    const { db, chatId, userId, } = await setup();
    captureAudit();
    try {
      await dispatchCommand(db, config, userId, chatId, "/narrate The sky darkens.",);
      const events = auditEvents();
      expect(events,).toHaveLength(1,);

      const [event,] = events;
      expect(event?.command,).toBe("narrate",);
      expect(event?.userId,).toBe(userId,);
      expect(event?.args,).toEqual(parseCommand("/narrate The sky darkens.",)!.args,);
      expect(event?.outputHash,).toMatch(/^[0-9a-f]{64}$/,);

      // Determinism: identical dispatch → identical hash (replay detection).
      const { db: db2, chatId: chatId2, userId: userId2, } = await setup();
      await dispatchCommand(db2, config, userId2, chatId2, "/narrate The sky darkens.",);
      expect(auditEvents(),).toHaveLength(2,);
      expect(auditEvents()[1]!.outputHash,).toBe(event?.outputHash,);
    } finally {
      if (priorLogger) { setGlobalLogger(priorLogger,); }
    }
  });

  it("still audits when the handler throws — the failure result is hashed", async () => {
    registerCommand("audit-throw-probe", async () => {
      throw new Error("probe failure",);
    }, { capabilities: ["read-chat",], },);

    const { db, chatId, userId, } = await setup();
    captureAudit();
    try {
      const outcome = await dispatchCommand(db, config, userId, chatId, "/audit-throw-probe",);
      expect(outcome.handled,).toBe(true,);
      const events = auditEvents();
      expect(events,).toHaveLength(1,);
      expect(events[0]!.command,).toBe("audit-throw-probe",);
      expect(events[0]!.outputHash,).toMatch(/^[0-9a-f]{64}$/,);
    } finally {
      __unregisterCommandForTests("audit-throw-probe",);
      if (priorLogger) { setGlobalLogger(priorLogger,); }
    }
  });
});
