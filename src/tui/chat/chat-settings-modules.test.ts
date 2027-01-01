// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Naming assertions for the chat-settings verb/security dispatcher modules. */
import { describe, expect, it, } from "bun:test";
import { dispatchSecurityCommand, } from "./chat-settings-security";
import { dispatchScheduledVerbs, } from "./chat-settings-verbs";

describe("chat-settings extracted dispatchers", () => {
  it("exposes the verb and security dispatchers", () => {
    expect(typeof dispatchScheduledVerbs,).toBe("function",);
    expect(typeof dispatchSecurityCommand,).toBe("function",);
  });

  it("decline verbs outside their group", async () => {
    expect(await dispatchScheduledVerbs({} as never, [], "keys",),).toBe(false,);
    expect(await dispatchSecurityCommand({} as never, [], "scheduled",),).toBe(false,);
  });
});
