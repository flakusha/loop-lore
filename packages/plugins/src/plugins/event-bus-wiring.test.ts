// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Wiring tests for FEAT-048: ensure chat lifecycle service operations fan out
 * plugin events through emitPluginEvent. We exercise the emit helper directly
 * with a synthetic handler buffer (the wiring call sites in
 * src/chat/service/crud/{create,delete,archive}.ts and src/chat/service/write.ts
 * all call into the same dispatcher).
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";

import { createLogger, getLogger, type Logger, setGlobalLogger, } from "../../../../src/logger";
import { dispatchPluginEvent, emitPluginEvent, } from "./event-bus";
import type { EventHandlerDefinition, } from "./types";

describe("FEAT-048: chat lifecycle plugin events", () => {
  let liveHandlers: EventHandlerDefinition[];

  beforeEach(() => {
    liveHandlers = [];
  },);

  afterEach(() => {
    liveHandlers = [];
  },);

  test("emitPluginEvent invokes registered chat.created handler with payload", async () => {
    const seen: unknown[] = [];
    liveHandlers.push({
      event: "chat.created",
      handler: async (data: unknown,) => {
        seen.push(data,);
      },
    },);

    const invoked = await emitPluginEvent(liveHandlers, "chat.created", {
      chatId: "abc",
      name: "Wired",
      createdBy: "u1",
    },);

    expect(invoked,).toBe(1,);
    expect(seen,).toEqual([{ chatId: "abc", name: "Wired", createdBy: "u1", },],);
  });

  test("emitPluginEvent error isolation: throwing handler does not block later ones", async () => {
    const okSeen: string[] = [];
    liveHandlers.push({
      event: "chat.archived",
      handler: async () => {
        throw new Error("plugin boom",);
      },
    },);

    liveHandlers.push({
      event: "chat.archived",
      handler: async () => {
        okSeen.push("reached",);
      },
    },);

    const errors: unknown[] = [];
    const invoked = await emitPluginEvent(liveHandlers, "chat.archived", { chatId: "x", }, {
      onError: (e: unknown,) => errors.push(e,),
    },);

    expect(invoked,).toBe(2,);
    expect(okSeen,).toEqual(["reached",],);
    expect(errors,).toHaveLength(1,);
  });

  test("emitPluginEvent without onError reports the failure to the logger", async () => {
    const messages: string[] = [];
    const probe = createLogger({ level: "warn", },);
    probe.addTransport({
      name: "probe",
      write: async (entry,) => {
        messages.push(String(entry.message,),);
      },
      flush: async () => {},
    },);

    let prior: Logger | null = null;
    try {
      prior = getLogger();
    } catch {
      // No logger installed yet is a valid state.
    }

    setGlobalLogger(probe,);
    try {
      liveHandlers.push({
        event: "chat.archived",
        handler: async () => {
          throw new Error("plugin boom",);
        },
      },);

      expect(await emitPluginEvent(liveHandlers, "chat.archived",),).toBe(1,);
      await probe.flush();
      expect(messages,).toContain("plugin event handler failed",);
    } finally {
      if (prior) setGlobalLogger(prior,);
    }
  });

  test("emitPluginEvent returns 0 when no handlers match the event", async () => {
    liveHandlers.push({ event: "other.event", handler: async () => {}, },);

    expect(await emitPluginEvent(liveHandlers, "chat.created", { chatId: "x", },),).toBe(0,);
  });
});

describe("TASK-harness-hook-contract: matcher, phase and result dispatch", () => {
  test("filters by exact tool, toolPattern, and phase", async () => {
    const seen: string[] = [];
    const handlers: EventHandlerDefinition[] = [{
      event: "tool.call",
      phase: "pre",
      matcher: { tool: "bash", },
      handler: async () => {
        seen.push("exact",);
      },
    }, {
      event: "tool.call",
      phase: "pre",
      matcher: { toolPattern: "^rtk_", },
      handler: async () => {
        seen.push("pattern",);
      },
    }, {
      event: "tool.call",
      phase: "pre",
      matcher: { tool: "read", },
      handler: async () => {
        seen.push("wrong-tool",);
      },
    }, {
      event: "tool.call",
      phase: "post",
      handler: async () => {
        seen.push("wrong-phase",);
      },
    }, {
      event: "tool.call",
      handler: async () => {
        seen.push("default-post",);
      },
    },];

    expect(await emitPluginEvent(handlers, "tool.call", {}, { phase: "pre", tool: "bash", },),).toBe(1,);
    expect(seen,).toEqual(["exact",],);

    expect(await emitPluginEvent(handlers, "tool.call", {}, { phase: "pre", tool: "rtk_run", },),).toBe(1,);
    expect(seen,).toEqual(["exact", "pattern",],);

    // Default phase is post and an absent matcher matches every dispatch.
    expect(await emitPluginEvent(handlers, "tool.call", {}, { tool: "bash", },),).toBe(2,);
    expect(seen,).toEqual(["exact", "pattern", "wrong-phase", "default-post",],);
  });

  test("collects results in order while isolating a throwing handler", async () => {
    const errors: unknown[] = [];
    const handlers: EventHandlerDefinition[] = [{ event: "e", handler: async () => ({ additionalContext: "one", }), }, {
      event: "e",
      handler: async () => {
        throw new Error("boom",);
      },
    }, { event: "e", handler: async () => ({ veto: true, reason: "no", }), },];

    const outcome = await dispatchPluginEvent(handlers, "e", undefined, {
      onError: (error: unknown,) => errors.push(error,),
    },);

    expect(outcome.invoked,).toBe(3,);
    expect(outcome.results,).toEqual([{ additionalContext: "one", }, { veto: true, reason: "no", },],);
    expect(errors,).toHaveLength(1,);
  });

  test("pre stopOnVeto short-circuits while post fans out to every handler", async () => {
    const preSeen: string[] = [];
    const preHandlers: EventHandlerDefinition[] = [{
      event: "tool.call",
      phase: "pre",
      handler: async () => {
        preSeen.push("veto",);
        return { veto: true, reason: "blocked", };
      },
    }, {
      event: "tool.call",
      phase: "pre",
      handler: async () => {
        preSeen.push("after",);
      },
    },];

    const pre = await dispatchPluginEvent(preHandlers, "tool.call", {}, { phase: "pre", stopOnVeto: true, },);
    expect(pre.invoked,).toBe(1,);
    expect(pre.results,).toHaveLength(1,);
    expect(preSeen,).toEqual(["veto",],);

    const postSeen: string[] = [];
    const postHandlers: EventHandlerDefinition[] = [{
      event: "tool.batch",
      handler: async () => {
        postSeen.push("first",);
        return { veto: true, };
      },
    }, {
      event: "tool.batch",
      handler: async () => {
        postSeen.push("second",);
      },
    },];

    const post = await dispatchPluginEvent(postHandlers, "tool.batch", {}, { phase: "post", },);
    expect(post.invoked,).toBe(2,);
    expect(post.results,).toHaveLength(1,);
    expect(postSeen,).toEqual(["first", "second",],);
  });
});
