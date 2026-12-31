// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for every chat-settings-api helper (stubbed fetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  addOwner,
  cancelReminder,
  cancelScheduled,
  clearBackground,
  convertToGroup,
  createInvite,
  createReminder,
  createScheduled,
  deleteChat,
  getBackground,
  joinByCode,
  listBackgrounds,
  listInvites,
  loadContext,
  loadOwners,
  loadPromptSections,
  loadPromptTemplateSummary,
  loadReminders,
  loadScheduled,
  migrateChat,
  removeOwner,
  renameChat,
  revokeInvite,
  setBackground,
  setFetch,
  transferOwnership,
  updateChat,
} from "./chat-settings-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

/** Stub a successful response while recording the exact request. */
function stub(data: unknown,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("chat-settings-api lifecycle", () => {
  it("renames via POST /rename", async () => {
    stub({ ok: true, },);
    expect(await renameChat({ chatId: "c/1", name: "New", sessionToken: "tok", },),).toEqual({
      ok: true,
      data: { ok: true, },
    },);

    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/chats/c%2F1/rename",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.body,).toEqual({ name: "New", },);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("updates via PUT with the patch verbatim", async () => {
    stub({ ok: true, },);
    await updateChat({ chatId: "c1", patch: { isPinned: true, name: "Pinned", }, },);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1",);
    expect(calls[0]!.options.method,).toBe("PUT",);
    expect(calls[0]!.options.body,).toEqual({ isPinned: true, name: "Pinned", },);
  });

  it("deletes via DELETE and maps the 204 to { deleted: true }", async () => {
    stub(undefined,);
    expect(await deleteChat({ chatId: "c1", },),).toEqual({ ok: true, data: { deleted: true, }, },);
    expect(calls[0]!.options.method,).toBe("DELETE",);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1",);
  });

  it("converts to group via POST /convert-to-group", async () => {
    stub({ chatId: "c1", addedParticipantIds: [], },);
    await convertToGroup({ chatId: "c1", },);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1/convert-to-group",);
    expect(calls[0]!.options.method,).toBe("POST",);
  });

  it("migrates with templateId only", async () => {
    stub({ newChatId: "c2", sourceChatId: "c1", },);
    await migrateChat({ chatId: "c1", templateId: "t1", },);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1/migrate",);
    expect(calls[0]!.options.body,).toEqual({ templateId: "t1", },);
  });
});

describe("chat-settings-api scheduled + reminders", () => {
  it("loads, creates and cancels scheduled messages", async () => {
    stub([{ id: "s1", sendAt: "2026-01-01T09:00:00.000Z", body: "hi", },],);
    const listed = await loadScheduled({ chatId: "c1", },);
    expect(listed.ok && listed.data[0]!.id,).toBe("s1",);
    expect(calls[0]!.options.method,).toBe("GET",);

    stub({ id: "s2", },);
    await createScheduled({ chatId: "c1", body: "later", sendAt: "2026-01-01T09:00:00.000Z", },);
    expect(calls[1]!.url,).toContain("/api/v1/chats/c1/scheduled",);
    expect(calls[1]!.options.method,).toBe("POST",);
    expect(calls[1]!.options.body,).toEqual({ body: "later", sendAt: "2026-01-01T09:00:00.000Z", },);

    stub({ ok: true, },);
    await cancelScheduled({ chatId: "c1", scheduledId: "s/2", },);
    expect(calls[2]!.url,).toContain("/api/v1/chats/c1/scheduled/s%2F2",);
    expect(calls[2]!.options.method,).toBe("DELETE",);
  });

  it("loads, creates and cancels reminders (not chat-scoped)", async () => {
    stub([{ id: "r1", },],);
    await loadReminders({ sessionToken: "tok", },);
    expect(calls[0]!.url,).toContain("/api/v1/reminders",);

    stub({ id: "r2", },);
    await createReminder({ messageId: "m1", remindAt: "2026-01-01T09:00:00.000Z", },);
    expect(calls[1]!.options.method,).toBe("POST",);
    expect(calls[1]!.options.body,).toEqual({ messageId: "m1", remindAt: "2026-01-01T09:00:00.000Z", },);

    stub({ ok: true, },);
    await cancelReminder({ id: "r2", },);
    expect(calls[2]!.url,).toContain("/api/v1/reminders/r2",);
    expect(calls[2]!.options.method,).toBe("DELETE",);
  });
});

describe("chat-settings-api context + prompt previews", () => {
  it("loads context", async () => {
    stub({ usedTokens: 10, budget: 100, },);
    const result = await loadContext({ chatId: "c1", },);
    expect(result.ok && result.data.usedTokens,).toBe(10,);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1/context",);
  });

  it("loads prompt sections with query params", async () => {
    stub({ sections: [], total: 0, },);
    await loadPromptSections({ chatId: "c1", actorId: "a1", provider: "p1", },);
    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/chats/c1/prompt-sections?actorId=a1&provider=p1",);
  });

  it("summarizes the prompt template without leaking prompt text", async () => {
    stub({ source: "override", prompt: "SECRET PROMPT TEXT", purpose: "chat", },);
    const result = await loadPromptTemplateSummary({ chatId: "c1", },);
    expect(result,).toEqual({ ok: true, data: { source: "override", length: "SECRET PROMPT TEXT".length, }, },);
    expect(JSON.stringify(result,),).not.toContain("SECRET",);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1/prompt-template",);
  });
});

describe("chat-settings-api owners + transfer", () => {
  it("lists, adds and removes owners", async () => {
    stub({ chatId: "c1", owners: ["u1", "u2",], },);
    const listed = await loadOwners({ chatId: "c1", },);
    expect(listed.ok && listed.data.owners,).toEqual(["u1", "u2",],);

    stub({ ok: true, owners: ["u1", "u2", "u3",], },);
    await addOwner({ chatId: "c1", actorId: "u3", reason: "because", },);
    expect(calls[1]!.options.method,).toBe("POST",);
    expect(calls[1]!.options.body,).toEqual({ actorId: "u3", reason: "because", },);

    stub({ ok: true, owners: ["u1",], },);
    await removeOwner({ chatId: "c1", userId: "u2", reason: "left", },);
    expect(calls[2]!.options.method,).toBe("DELETE",);
    expect(calls[2]!.url,).toContain("/api/v1/chats/c1/owners/u2?reason=left",);
  });

  it("transfer always builds in confirm: true", async () => {
    stub({ ok: true, },);
    await transferOwnership({ chatId: "c1", newOwnerId: "u9", },);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1/transfer-ownership",);
    expect(calls[0]!.options.body,).toEqual({ newOwnerId: "u9", confirm: true, },);
  });
});

describe("chat-settings-api invites + backgrounds", () => {
  it("unwraps the { data } invite list and creates/revokes/joins", async () => {
    stub({ data: [{ id: "i1", code: "abc", },], meta: {}, },);
    const listed = await listInvites({ chatId: "c1", },);
    expect(listed.ok && listed.data[0]!.code,).toBe("abc",);

    stub({ id: "i2", code: "xyz", },);
    await createInvite({ chatId: "c1", maxUses: 3, },);
    expect(calls[1]!.options.method,).toBe("POST",);
    expect(calls[1]!.options.body,).toEqual({ maxUses: 3, },);

    stub(undefined,);
    expect(await revokeInvite({ chatId: "c1", inviteId: "i2", },),).toEqual({ ok: true, data: { revoked: true, }, },);
    expect(calls[2]!.options.method,).toBe("DELETE",);
    expect(calls[2]!.url,).toContain("/api/v1/chats/c1/invites/i2",);

    stub({ chatId: "c9", alreadyMember: false, },);
    const joined = await joinByCode({ code: "x/y", },);
    expect(joined.ok && joined.data.chatId,).toBe("c9",);
    expect(calls[3]!.url,).toContain("/api/v1/invites/x%2Fy/join",);
    expect(calls[3]!.options.method,).toBe("POST",);
  });

  it("lists the catalog (unwrapped) and gets/sets/clears the assignment", async () => {
    stub({ data: [{ id: "b1", name: "dawn", },], meta: {}, },);
    const catalog = await listBackgrounds({ sessionToken: "tok", },);
    expect(catalog.ok && catalog.data[0]!.name,).toBe("dawn",);
    expect(calls[0]!.url,).toContain("/api/v1/backgrounds",);

    stub({ data: { id: "b1", name: "dawn", }, meta: {}, },);
    const current = await getBackground({ chatId: "c1", },);
    expect(current.ok && current.data?.id,).toBe("b1",);
    expect(calls[1]!.url,).toContain("/api/v1/chats/c1/background",);

    stub({ data: { id: "b1", }, },);
    await setBackground({ chatId: "c1", backgroundId: "b1", },);
    expect(calls[2]!.options.method,).toBe("POST",);
    expect(calls[2]!.options.body,).toEqual({ backgroundId: "b1", },);

    stub({ ok: true, },);
    await clearBackground({ chatId: "c1", },);
    expect(calls[3]!.options.method,).toBe("DELETE",);
  });

  it("maps failures to HTTP status without leaking the body", async () => {
    setFetch(
      <T,>() =>
        Promise.resolve({
          ok: false,
          error: new Error("body: secret",),
          status: 403,
          headers: new Headers(),
        },) as Promise<FetchResult<T>>,
    );

    const result = await loadScheduled({ chatId: "c1", },);
    expect(result,).toEqual({ ok: false, error: "HTTP 403", status: 403, },);
  });
});
