// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Dispatch tests for chat-settings/security slash verbs (stubbed fetch seams). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setSecurityFetch, } from "../security-api";
import { setFetch as setSettingsFetch, } from "./chat-settings-api";
import {
  CHAT_SETTINGS_COMMANDS,
  CHAT_SETTINGS_SECURITY_COMMANDS,
  dispatchChatSettingsCommand,
  parseIsoInstant,
  SECURITY_COMMANDS,
} from "./chat-settings-commands";
import type { ChatHost, } from "./types";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

/** Stub both seams: record the request, answer the next payload (bare). */
function stubAll(...payloads: unknown[]) {
  let next = 0;
  const answer = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    const data = payloads[Math.min(next++, payloads.length - 1,)];
    return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
  };

  setSettingsFetch(answer,);
  setSecurityFetch(answer,);
}

/** Bare host surface the dispatcher touches, with assertion sinks. */
function commandHost(chatId: string | null = "chat-1",) {
  const state = { errors: [] as string[], messages: [] as { content: string }[], };
  const host = {
    chatId,
    sessionToken: "tok" as string | undefined,
    showError(message: string,) {
      state.errors.push(message,);
    },
    addMessage(message: { content: string },) {
      state.messages.push(message,);
    },
  } as unknown as ChatHost;

  return { host, state, };
}

afterEach(() => {
  setSettingsFetch(safeFetch,);
  setSecurityFetch(safeFetch,);
  calls.length = 0;
},);

describe("descriptors", () => {
  it("exports chat-settings and security descriptor lists for registration", () => {
    expect(CHAT_SETTINGS_COMMANDS.map((c,) => c.name),).toEqual([
      "rename",
      "scheduled",
      "remind",
      "reminders",
      "context",
      "prompt-sections",
      "owners",
      "transfer",
      "invite",
      "join",
      "background",
      "convert-group",
      "delete-chat",
    ],);

    expect(SECURITY_COMMANDS.map((c,) => c.name),).toEqual(["keys", "encryption",],);
    expect(CHAT_SETTINGS_SECURITY_COMMANDS.length,).toBe(
      CHAT_SETTINGS_COMMANDS.length + SECURITY_COMMANDS.length,
    );
  });
});

describe("dispatchChatSettingsCommand gating", () => {
  it("leaves unrelated text to the plain message path", async () => {
    const { host, } = commandHost();
    expect(await dispatchChatSettingsCommand(host, "hello",),).toBe(false,);
    expect(calls.length,).toBe(0,);
  });

  it("requires confirm for transfer — no fetch without it, fetch with it", async () => {
    const { host, state, } = commandHost();
    stubAll({ ok: true, },);
    expect(await dispatchChatSettingsCommand(host, "/transfer user-9",),).toBe(true,);
    expect(calls.length,).toBe(0,);
    expect(state.errors[0],).toContain("confirm",);

    expect(await dispatchChatSettingsCommand(host, "/transfer user-9 confirm",),).toBe(true,);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.options.body,).toEqual({ newOwnerId: "user-9", confirm: true, },);
    expect(state.messages[0]!.content,).toContain("user-9",);
  });

  it("requires confirm for /delete-chat and /convert-group — no fetch without them", async () => {
    const { host, state, } = commandHost();
    stubAll({ ok: true, },);
    await dispatchChatSettingsCommand(host, "/delete-chat",);
    await dispatchChatSettingsCommand(host, "/convert-group",);
    expect(calls.length,).toBe(0,);
    expect(state.errors.length,).toBe(2,);

    await dispatchChatSettingsCommand(host, "/delete-chat confirm",);
    await dispatchChatSettingsCommand(host, "/convert-group confirm",);
    expect(calls.length,).toBe(2,);
    expect(calls[0]!.options.method,).toBe("DELETE",);
    expect(calls[1]!.url,).toContain("/convert-to-group",);
  });

  it("requires confirm for key rotation/revocation — no fetch without it", async () => {
    const { host, } = commandHost();
    stubAll({ id: "k9", status: "active", message: "rotated", },);
    await dispatchChatSettingsCommand(host, "/keys rotate",);
    await dispatchChatSettingsCommand(host, "/keys revoke k1",);
    expect(calls.length,).toBe(0,);
    await dispatchChatSettingsCommand(host, "/keys rotate confirm",);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toContain("/api/v1/keys/rotate",);
  });

  it("rejects chat-scoped verbs with no active chat (no fetch)", async () => {
    const { host, state, } = commandHost(null,);
    stubAll({},);
    await dispatchChatSettingsCommand(host, "/rename New name",);
    expect(calls.length,).toBe(0,);
    expect(state.errors[0],).toContain("No active chat",);
  });
});

describe("dispatchChatSettingsCommand verbs", () => {
  it("renames the chat", async () => {
    const { host, state, } = commandHost();
    stubAll({ ok: true, },);
    await dispatchChatSettingsCommand(host, "/rename Aurora chat",);
    expect(calls[0]!.options.body,).toEqual({ name: "Aurora chat", },);
    expect(state.messages[0]!.content,).toContain("Aurora chat",);
  });

  it("schedules with a validated ISO instant echoed back; invalid ISO = usage, no fetch", async () => {
    const { host, state, } = commandHost();
    stubAll({ id: "s1", },);
    await dispatchChatSettingsCommand(host, "/scheduled not-a-time hello",);
    expect(calls.length,).toBe(0,);
    expect(state.errors[0],).toContain("Usage:",);

    await dispatchChatSettingsCommand(host, "/scheduled 2026-01-01T09:00:00Z hello there",);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.options.body,).toEqual({ body: "hello there", sendAt: "2026-01-01T09:00:00.000Z", },);
    expect(state.messages[0]!.content,).toContain("2026-01-01T09:00:00.000Z",);
  });

  it("lists scheduled rows numbered", async () => {
    const { host, state, } = commandHost();
    stubAll([{ id: "s1", sendAt: "2026-01-01T09:00:00.000Z", body: "hi", },],);
    await dispatchChatSettingsCommand(host, "/scheduled",);
    expect(state.messages[0]!.content,).toContain("1.",);
    expect(state.messages[0]!.content,).toContain("hi",);
  });

  it("arms a reminder without an active chat; invalid ISO = usage, no fetch", async () => {
    const { host, state, } = commandHost(null,);
    stubAll({ id: "r1", },);
    await dispatchChatSettingsCommand(host, "/remind garbage m1",);
    expect(calls.length,).toBe(0,);
    expect(state.errors[0],).toContain("Usage:",);

    await dispatchChatSettingsCommand(host, "/remind 2026-06-01T12:00:00Z m1",);
    expect(calls[0]!.options.body,).toEqual({ messageId: "m1", remindAt: "2026-06-01T12:00:00.000Z", },);
    expect(state.messages[0]!.content,).toContain("2026-06-01T12:00:00.000Z",);
  });

  it("renders context and owners, joins by code without an active chat", async () => {
    const { host, state, } = commandHost();
    stubAll({ usedTokens: 42, budget: 100, }, { chatId: "c1", owners: ["u1", "u2",], }, {
      chatId: "c9",
      alreadyMember: true,
    },);

    await dispatchChatSettingsCommand(host, "/context",);
    expect(state.messages[0]!.content,).toContain("usedTokens: 42",);
    await dispatchChatSettingsCommand(host, "/owners",);
    expect(state.messages[1]!.content,).toContain("u2",);
    await dispatchChatSettingsCommand(host, "/join code-1",);
    expect(state.messages[2]!.content,).toContain("c9",);
    expect(calls[2]!.url,).toContain("/api/v1/invites/code-1/join",);
  });

  it("shows encryption status; migrate/verify answer unavailable without a fetch", async () => {
    const { host, state, } = commandHost(null,);
    stubAll({ encryptionEnabled: true, anonymousMode: false, },);
    await dispatchChatSettingsCommand(host, "/encryption",);
    expect(state.messages[0]!.content,).toContain("enabled",);
    await dispatchChatSettingsCommand(host, "/encryption migrate",);
    expect(calls.length,).toBe(1,);
    expect(state.errors[0],).toContain("not available",);
  });

  it("lists keys and creates one rendering id/name/status only (never a secret field)", async () => {
    const { host, state, } = commandHost(null,);
    stubAll(
      { keys: [{ id: "k1", name: "main", status: "active", },], },
      { id: "k2", name: "backup", status: "active", secret: "DO-NOT-PRINT", },
    );

    await dispatchChatSettingsCommand(host, "/keys",);
    expect(state.messages[0]!.content,).toContain("k1",);
    await dispatchChatSettingsCommand(host, "/keys create backup",);
    expect(state.messages[1]!.content,).toContain("k2",);
    expect(state.messages[1]!.content,).not.toContain("DO-NOT-PRINT",);
  });

  it("sets a background by catalog number", async () => {
    const { host, state, } = commandHost();
    stubAll(
      [{ id: "b1", name: "dawn", }, { id: "b2", name: "dusk", },],
      { data: { id: "b2", }, },
    );

    await dispatchChatSettingsCommand(host, "/background set 2",);
    expect(calls[1]!.options.body,).toEqual({ backgroundId: "b2", },);
    expect(state.messages[0]!.content,).toContain("b2",);
  });
});

describe("parseIsoInstant", () => {
  it("canonicalizes valid ISO instants and rejects garbage", () => {
    expect(parseIsoInstant("2026-01-01T09:00:00Z",),).toBe("2026-01-01T09:00:00.000Z",);
    expect(parseIsoInstant("hello",),).toBeNull();
    expect(parseIsoInstant("2026-13-45T99:99:99Z",),).toBeNull();
  });
});

describe("dispatchChatSettingsCommand branch coverage", () => {
  it("reports server failures and validates missing arguments", async () => {
    const { host, state, } = commandHost();
    setSettingsFetch(
      <T,>() => Promise.resolve({ ok: false, error: new Error("boom",), status: 500, } as FetchResult<T>,),
    );

    await dispatchChatSettingsCommand(host, "/rename New name",);
    expect(state.errors.at(-1,),).toContain("HTTP 500",);

    stubAll({},);
    await dispatchChatSettingsCommand(host, "/join",);
    expect(state.errors.at(-1,),).toContain("Usage: /join",);
    await dispatchChatSettingsCommand(host, "/rename",);
    expect(state.errors.at(-1,),).toContain("Usage: /rename",);
    await dispatchChatSettingsCommand(host, "/scheduled cancel",);
    expect(state.errors.at(-1,),).toContain("Usage: /scheduled cancel",);
  });

  it("cancels scheduled messages and reminders by number and id", async () => {
    const { host, state, } = commandHost();
    stubAll([{ id: "s1", sendAt: "2026-01-01T09:00:00.000Z", body: "one", }, { id: "s2", body: "two", },], {
      id: "s2",
    },);

    await dispatchChatSettingsCommand(host, "/scheduled cancel 2",);
    expect(calls[0]!.url,).toContain("/scheduled",);
    expect(calls[1]!.options.method,).toBe("DELETE",);
    expect(calls[1]!.url,).toContain("/scheduled/s2",);

    stubAll({ id: "raw-id", },);
    await dispatchChatSettingsCommand(host, "/scheduled cancel raw-id",);
    expect(calls.at(-1,)!.url,).toContain("/scheduled/raw-id",);

    stubAll([],);
    await dispatchChatSettingsCommand(host, "/scheduled cancel 9",);
    expect(state.errors.at(-1,),).toContain('No scheduled message "9"',);

    stubAll([{ id: "r1", remindAt: "2026-01-02T00:00:00.000Z", messageId: "m1", },],);
    await dispatchChatSettingsCommand(host, "/reminders",);
    expect(state.messages.at(-1,)!.content,).toContain("m1",);
    stubAll([{ id: "r1", remindAt: "2026-01-02T00:00:00.000Z", messageId: "m1", },], { id: "r1", },);
    await dispatchChatSettingsCommand(host, "/reminders cancel 1",);
    expect(calls.some((c,) => c.options.method === "DELETE" && c.url.includes("/reminders/r1",)),).toBe(true,);

    stubAll({ id: "direct", },);
    await dispatchChatSettingsCommand(host, "/reminders cancel direct",);
    expect(calls.at(-1,)!.url,).toContain("/reminders/direct",);

    stubAll([],);
    await dispatchChatSettingsCommand(host, "/reminders cancel 9",);
    expect(state.errors.at(-1,),).toContain('No reminder "9"',);
  });

  it("renders prompt sections, owner/invite mutations, background views and key revoke", async () => {
    const { host, state, } = commandHost();
    stubAll({
      sections: [
        { name: "world", tokens: 120, chars: 500, dropped: "true", },
        { name: "chat", tokens: 80, chars: 200, },
      ],
      budget: 4000,
    },);

    await dispatchChatSettingsCommand(host, "/prompt-sections",);
    expect(state.messages.at(-1,)!.content,).toContain("(dropped)",);
    expect(state.messages.at(-1,)!.content,).toContain("budget: 4000",);

    stubAll({ budget: 10, },);
    await dispatchChatSettingsCommand(host, "/prompt-sections",);
    expect(state.messages.at(-1,)!.content,).toContain("budget: 10",);

    stubAll({},);
    await dispatchChatSettingsCommand(host, "/owners add u9 reason here",);
    expect(calls.at(-1,)!.options.body,).toEqual({ actorId: "u9", reason: "reason here", },);
    await dispatchChatSettingsCommand(host, "/owners add",);
    expect(state.errors.at(-1,),).toContain("Usage: /owners add",);

    stubAll({},);
    await dispatchChatSettingsCommand(host, "/owners remove u9 confirm",);
    expect(calls.at(-1,)!.options.method,).toBe("DELETE",);
    await dispatchChatSettingsCommand(host, "/owners remove u9",);
    expect(state.errors.at(-1,),).toContain("Usage: /owners remove",);

    stubAll([{ id: "i1", code: "abc", },],);
    await dispatchChatSettingsCommand(host, "/invite",);
    expect(state.messages.at(-1,)!.content,).toContain("i1",);
    stubAll({ id: "i2", code: "def", },);
    await dispatchChatSettingsCommand(host, "/invite create",);
    expect(state.messages.at(-1,)!.content,).toContain("def",);
    stubAll({},);
    await dispatchChatSettingsCommand(host, "/invite revoke i9 confirm",);
    expect(calls.at(-1,)!.options.method,).toBe("DELETE",);
    await dispatchChatSettingsCommand(host, "/invite revoke i9",);
    expect(state.errors.at(-1,),).toContain("Usage: /invite revoke",);

    stubAll([{ id: "b1", name: "dawn", },],);
    await dispatchChatSettingsCommand(host, "/background list",);
    expect(state.messages.at(-1,)!.content,).toContain("dawn",);
    stubAll({},);
    await dispatchChatSettingsCommand(host, "/background clear",);
    expect(calls.at(-1,)!.options.method,).toBe("DELETE",);
    stubAll(null,);
    await dispatchChatSettingsCommand(host, "/background",);
    expect(state.messages.at(-1,)!.content,).toBe("No background assigned.",);
    stubAll({ id: "b9", name: "dusk", },);
    await dispatchChatSettingsCommand(host, "/background",);
    expect(state.messages.at(-1,)!.content,).toContain("dusk",);
    await dispatchChatSettingsCommand(host, "/background set",);
    expect(state.errors.at(-1,),).toContain("Usage: /background set",);
    stubAll([],);
    await dispatchChatSettingsCommand(host, "/background set 5",);
    expect(state.errors.at(-1,),).toContain('No background "5"',);

    stubAll({},);
    await dispatchChatSettingsCommand(host, "/keys create",);
    expect(state.errors.at(-1,),).toContain("Usage: /keys create",);
    stubAll({ id: "k3", },);
    await dispatchChatSettingsCommand(host, "/keys revoke k3 confirm",);
    expect(calls.at(-1,)!.url,).toContain("/keys/k3",);
    stubAll({ keys: [], },);
    await dispatchChatSettingsCommand(host, "/keys",);
    expect(state.messages.at(-1,)!.content,).toBe("(no keys)",);
    stubAll({ encryptionEnabled: false, anonymousMode: true, },);
    await dispatchChatSettingsCommand(host, "/encryption",);
    expect(state.messages.at(-1,)!.content,).toContain("disabled",);
    await dispatchChatSettingsCommand(host, "/encryption verify",);
    expect(state.errors.at(-1,),).toContain("not available",);
  });
});
