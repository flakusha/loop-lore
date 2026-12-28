// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Direct tests for the dispatch envelope's locale rendering.
// RESOURCE CONTRACT (parallel-safe): pure functions only — no DB, no network,
// no fs, no env mutation.

import { describe, expect, test, } from "bun:test";
import { sys, } from "../../assistant/commands/i18n/system-message";
import { createI18nContext, } from "../../middleware/i18n";
import { commandResponse, localizedSystemMessage, } from "./command-shared";

describe("localizedSystemMessage", () => {
  test("re-renders a catalog descriptor in the requester's locale", () => {
    const result = sys("assistant.review.characterNotFound",);

    expect(localizedSystemMessage(result, createI18nContext("de",).t,),).toBe("Charakter nicht gefunden.",);
    expect(localizedSystemMessage(result, createI18nContext("fr",).t,),).toBe("Personnage introuvable.",);
  });

  test("falls back to the handler's English string without a translator", () => {
    const result = sys("assistant.review.characterNotFound",);

    expect(localizedSystemMessage(result,),).toBe("Character not found.",);
  });

  test("keeps a plain-string message as-is", () => {
    const result = { handled: true, systemMessage: "plain", };

    expect(localizedSystemMessage(result, createI18nContext("de",).t,),).toBe("plain",);
    expect(localizedSystemMessage({ handled: true, },),).toBeUndefined();
  });

  test("commandResponse localizes the envelope's systemMessage", async () => {
    const outcome = commandResponse("review", sys("assistant.review.characterNotFound",), createI18nContext("de",).t,);
    expect(outcome.handled,).toBe(true,);
    if (!outcome.handled) { return; }

    const body = await outcome.response.json() as { command: string; systemMessage: string; action: unknown };
    expect(body.command,).toBe("review",);
    expect(body.systemMessage,).toBe("Charakter nicht gefunden.",);
    expect(body.action,).toBeNull();
  });
});
