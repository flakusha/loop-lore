// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Translation of the chat generation poll label. apiFetch is doubled only under --isolate. */
import { afterAll, beforeAll, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import type { TranslationMap, } from "../i18n";
import { chatGenerationPolling, harnessPayload, } from "./chat-generation-polling";
import { createLogger, } from "./logger";
import type { ChatState, } from "./types";

let statusBody: unknown = { isActive: false, };

// Bun hoists mock.module, so the poll module binds the doubled apiFetch.
if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async () => new Response(JSON.stringify(statusBody,), { status: 200, },),
  }),);
}

interface PollHost {
  activeChat: string | null;
  isGenerating: boolean;
  activeAttemptId: string | null;
  generationDetail: unknown;
  generationLabel: string;
  loads: string[];
  loadMessages(): Promise<void>;
}

function host(): PollHost {
  return {
    activeChat: "chat-1",
    isGenerating: false,
    activeAttemptId: null,
    generationDetail: null,
    generationLabel: "idle",
    loads: [],
    async loadMessages() {
      this.loads.push("messages",);
    },
  };
}

describeOrSkip("checkGenerationStatus translated label", () => {
  const realCatalog = globalThis.__localeStrings;

  beforeAll(() => {
    createLogger({ level: "error", },);
    globalThis.__localeStrings = {
      status: {
        characterResponding: "Character is responding...",
        generatingProgress: "Generating{elapsed}{chars}",
        generationElapsed: " ({seconds}s)",
        generationChars: " · {count} chars",
      },
    } as TranslationMap;
  },);

  afterAll(() => {
    globalThis.__localeStrings = realCatalog;
  },);

  test("active detail translates elapsed and char params", async () => {
    statusBody = {
      isActive: true,
      attemptId: "a1",
      generation: {
        attemptId: "a1",
        status: "running",
        elapsedMs: 2000,
        chunksReceived: 2,
        charsReceived: 50,
      },
    };

    const h = host();
    await chatGenerationPolling.checkGenerationStatus!.call(h as unknown as ChatState, "chat-1",);
    expect(h.generationLabel,).toBe("Generating (2s) · 50 chars",);
  });

  test("finished attempt restores the base translated label", async () => {
    statusBody = { isActive: false, };
    const h = host();
    h.isGenerating = true;
    h.activeAttemptId = "a1";
    h.generationLabel = "Generating (9s) · 99 chars";
    await chatGenerationPolling.checkGenerationStatus!.call(h as unknown as ChatState, "chat-1",);
    expect(h.generationLabel,).toBe("Character is responding...",);
    expect(h.loads,).toEqual(["messages",],);
  });

  test("idle without an attempt restores the base translated label", async () => {
    statusBody = { isActive: false, };
    const h = host();
    h.generationLabel = "Generating (9s)";
    await chatGenerationPolling.checkGenerationStatus!.call(h as unknown as ChatState, "chat-1",);
    expect(h.generationLabel,).toBe("Character is responding...",);
  });
},);

test("harnessPayload parses a JSON object frame body", () => {
  expect(harnessPayload('{"status":"done","n":2}',),).toEqual({ status: "done", n: 2, },);
  expect(harnessPayload("{}",),).toEqual({},);
});

test("harnessPayload yields an empty payload for malformed or non-object bodies", () => {
  expect(harnessPayload("not json",),).toEqual({},);
  expect(harnessPayload("",),).toEqual({},);
  expect(harnessPayload("42",),).toEqual({},);
  expect(harnessPayload("null",),).toEqual({},);
  expect(harnessPayload('"text"',),).toEqual({},);
});
