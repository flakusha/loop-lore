// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Direct tests for the external-tools message builders.
// RESOURCE CONTRACT (parallel-safe): pure functions only — no DB, no network,
// no fs, no env mutation.

import { describe, expect, test, } from "bun:test";
import { createI18nContext, } from "../../middleware/i18n";
import {
  CHAT_OUTPUT_LIMIT,
  disabledResult,
  formatResult,
  WORKTREE_DENIED,
  worktreeRefusal,
} from "./external-tools-messages";
import { renderMessage, } from "./i18n/system-message";

describe("external-tools messages", () => {
  test("formatResult labels a successful body and marks it untrusted", () => {
    const result = formatResult("rtk read", { content: "hello", isError: false, },);
    expect(result.systemMessage,).toBe("**rtk read**\nhello",);
    expect(result.untrusted,).toBe(true,);
  });

  test("formatResult flags a failed tool", () => {
    expect(formatResult("ctx ctx_tree", { content: "boom", isError: true, },).systemMessage,).toBe(
      "**ctx ctx_tree failed**\nboom",
    );
  });

  test("formatResult truncates past the chat limit", () => {
    const result = formatResult("rtk read", { content: "x".repeat(CHAT_OUTPUT_LIMIT + 50,), isError: false, },);
    expect(result.systemMessage,).toBe(
      `**rtk read**\n${"x".repeat(CHAT_OUTPUT_LIMIT,)}\n… truncated after ${CHAT_OUTPUT_LIMIT} characters`,
    );
  });

  test("disabledResult and worktreeRefusal name the command and the code", () => {
    expect(disabledResult("rtk",).systemMessage,).toContain("`/rtk` is unavailable.",);
    const refusal = worktreeRefusal("worktree_denied", WORKTREE_DENIED,);
    expect(refusal.systemMessage,).toBe(
      "**Worktree refused:** worktree_denied: no server-issued worktree assignment for this command",
    );

    expect(renderMessage(refusal.systemMessageKey!, createI18nContext("de",).t,),).toContain(
      "keine vom Server erteilte Worktree-Zuweisung",
    );
  });
});
