// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Focused tests for the shared generate-route seams. No DB, timers or ports:
 * both hooks are stubbed per test file, so the suite is parallel-safe and
 * deterministic.
 */
import { expect, it, mock, } from "bun:test";
import type { Config, } from "../../config/schema";
import { describeOrSkipStrict, STRICTLY_ISOLATED, } from "../../test-utils/isolate-only";
import type { GenerateRequest, } from "./types";

const memoryCalls: unknown[][] = [];
const carriageCalls: unknown[][] = [];

if (STRICTLY_ISOLATED) {
  mock.module("../../memory", () => ({
    extractAndStoreMemories: async (...args: unknown[]) => {
      memoryCalls.push(args,);
    },
  }),);

  mock.module("../../chat/service/carriage-authoring", () => ({
    authorCarriageIfEnabled: async (...args: unknown[]) => {
      carriageCalls.push(args,);
    },
  }),);
}

const {
  backgroundFailureLogger,
  NO_COMPRESSION,
  runPostDeliverySideEffects,
} = await import("./shared");

describeOrSkipStrict("shared generate-route seams", () => {
  const fakeLog = () => {
    const logged: unknown[][] = [];
    return {
      logged,
      log: {
        error: (...args: unknown[]) => {
          logged.push(args,);
        },
      },
    };
  };

  it("NO_COMPRESSION is a zero baseline", () => {
    expect(NO_COMPRESSION,).toEqual({
      droppedTokens: 0,
      droppedSections: [],
      compacted: false,
      compactedTokens: 0,
    },);
  });

  it("backgroundFailureLogger forwards the label and an Error", () => {
    const { logged, log, } = fakeLog();
    const error = new Error("boom",);
    backgroundFailureLogger(log, "Memory extraction failed",)(error,);
    expect(logged,).toEqual([["Memory extraction failed", error,],],);
  });

  it("backgroundFailureLogger normalises a non-Error rejection", () => {
    const { logged, log, } = fakeLog();
    backgroundFailureLogger(log, "Carriage authoring failed",)("string failure",);
    expect(logged,).toEqual([["Carriage authoring failed", undefined,],],);
  });

  it("runPostDeliverySideEffects passes the same payload to both hooks", () => {
    const { log, } = fakeLog();
    const cfg = {} as Config;
    const input = { actorId: "actor-1", chatId: "chat-1", } as GenerateRequest;
    runPostDeliverySideEffects({
      database: {} as never,
      input,
      messageId: "msg-1",
      cfg,
      userId: "user-1",
      aiContent: "hello",
      log,
    },);

    expect(memoryCalls.at(-1,),).toEqual([{}, {
      actorId: "actor-1",
      chatId: "chat-1",
      messageId: "msg-1",
      sourceMessageIds: ["msg-1",],
      extractionKind: "single_response",
      aiContent: "hello",
      config: cfg,
      userId: "user-1",
    },],);

    expect(carriageCalls.at(-1,),).toEqual([{}, {
      chatId: "chat-1",
      aiContent: "hello",
      config: cfg,
      userId: "user-1",
    },],);
  });
},);
