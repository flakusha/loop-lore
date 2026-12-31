// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ChatPicker (pi-tui): list rendering, selection, the `c` create prompt and
 * its Escape/Enter semantics — driven through the setFetch / setCreateChat
 * seams. Pure component — render(width), handleInput(raw), capturesInput.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { createChat, } from "./chat-create-api";
import {
  ChatPicker,
  CREATE_STATUS,
  CREATE_TEMPLATE_STATUS,
  CREATING_STATUS,
  FILTER_STATUS,
  formatChatRow,
  formatJoinableRow,
  loadChats,
  NO_CHATS_MESSAGE,
  OPEN_BY_ID_STATUS,
  setCreateChat,
  setFetch,
  setJoinChat,
} from "./chat-picker";
import type { ChatPickerTemplate, ChatSummary, JoinableChatSummary, } from "./chat-picker";
import { stripRows, tick, until, } from "./test-support";

const CHATS: ChatSummary[] = [
  { id: "11111111-1111-1111-1111-111111111111", name: "Alpha", is_pinned: null, },
  { id: "22222222-2222-2222-2222-222222222222", name: "Beta", is_pinned: "archived", },
];

const TEMPLATES: ChatPickerTemplate[] = [
  { id: "tmpl-battle", name: "Battle", },
  { id: "tmpl-vn", name: "Visual Novel", },
];

function stubFetch(chats: ChatSummary[], templates: ChatPickerTemplate[] | null,): void {
  setFetch(
    <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
      Promise.resolve({
        ok: true,
        data: (url.endsWith("/api/v1/chat-setup-templates",)
          ? templates ?? []
          : { data: chats, }) as T,
        status: 200,
        headers: new Headers(),
      },),
  );
}

function stubChats(chats: ChatSummary[],): void {
  stubFetch(chats, null,);
}

function stubChatsAndTemplates(chats: ChatSummary[], templates: ChatPickerTemplate[],): void {
  stubFetch(chats, templates,);
}

afterEach(() => {
  setFetch(safeFetch,);
  setCreateChat(createChat,);
  setJoinChat();
},);

function build(onSelect: (chatId: string,) => void = () => {},): ChatPicker {
  return new ChatPicker({
    sessionToken: "tok",
    onSelect,
    getViewportRows: () => 20,
  },);
}

describe("ChatPicker", () => {
  it("loads chats on show and renders names with short ids", async () => {
    stubChats(CHATS,);
    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    const rows = stripRows(picker.render(60,),).join("\n",);
    expect(rows,).toContain("Alpha",);
    expect(rows,).toContain("Beta",);
    expect(rows,).toContain("(11111111…)",);
    expect(rows,).toContain("[archived]",);
    expect(rows,).toContain("2 chat(s) | Enter: bind chat",);
    expect(picker.isVisible(),).toBe(true,);
  });

  it("Enter on the highlighted row selects that chat", async () => {
    stubChats(CHATS,);
    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    picker.handleInput("\x1b[B",); // down to Beta
    picker.handleInput("\r",);
    expect(picked,).toEqual([CHATS[1]!.id,],);
  });

  it("vi keys move the cursor", async () => {
    stubChats(CHATS,);
    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("j",);
    const rows = stripRows(picker.render(60,),);
    expect(rows.some((row,) => row.includes("> [archived] Beta",)),).toBe(true,);
  });

  it("renders the empty state when no chats exist", async () => {
    stubChats([],);
    const picker = build();
    picker.show();
    await tick(2,);

    const rows = stripRows(picker.render(60,),).join("\n",);
    expect(rows,).toContain(NO_CHATS_MESSAGE,);
  });

  it("renders the load failure in place of the list", async () => {
    setFetch(
      <T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
        Promise.resolve({
          ok: false,
          error: new Error("boom",),
          status: 500,
          headers: new Headers(),
        },),
    );

    const picker = build();
    picker.show();
    await tick(2,);

    const rows = stripRows(picker.render(60,),).join("\n",);
    expect(rows,).toContain("Failed to load chats: HTTP 500",);
  });

  it("`c` opens the prompt; typing routes into it and Enter commits", async () => {
    stubChats(CHATS,);
    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    expect(picker.isPromptOpen(),).toBe(true,);
    expect(stripRows(picker.render(60,),).join("\n",),).toContain(CREATE_STATUS,);
    expect(picker.capturesInput("x",),).toBe(true,);
    expect(picker.capturesInput("\x1b",),).toBe(true,);
    expect(picker.capturesInput("\x1bOP",),).toBe(false,); // F1 stays with the shell

    picker.handleInput("n",);
    picker.handleInput("y",);
    setCreateChat(async () => ({ ok: true, chatId: "new-chat", }));
    picker.handleInput("\r",);
    await tick();

    expect(picked,).toEqual(["new-chat",],);
    expect(picker.isPromptOpen(),).toBe(false,);
  });

  it("F7/F8 stay with the shell while the create prompt is open", async () => {
    stubChats(CHATS,);
    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    expect(picker.isPromptOpen(),).toBe(true,);
    expect(picker.capturesInput("\x1b[18~",),).toBe(false,); // F7
    expect(picker.capturesInput("\x1b[19~",),).toBe(false,); // F8
  });

  it("Esc inside the prompt cancels it without closing the overlay", async () => {
    stubChats(CHATS,);
    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    picker.handleInput("\x1b",);
    expect(picker.isPromptOpen(),).toBe(false,);
    expect(picker.isVisible(),).toBe(true,);
  });

  it("a blank name is rejected locally", async () => {
    stubChats(CHATS,);
    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    picker.handleInput("\r",);
    expect(picker.isPromptOpen(),).toBe(false,);
    expect(picker.isCreating(),).toBe(false,);
  });

  it("a failed create lands the error on the footer", async () => {
    stubChats(CHATS,);
    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    picker.handleInput("z",);
    setCreateChat(async () => ({ ok: false, error: "name taken", }));
    picker.handleInput("\r",);
    await tick();

    expect(picker.isCreating(),).toBe(false,);
    expect(stripRows(picker.render(60,),).join("\n",),).toContain("name taken",);
  });

  it("dismiss hides an open picker and reports it", async () => {
    stubChats(CHATS,);
    const picker = build();
    expect(picker.dismiss(),).toBe(false,);

    picker.show();
    await tick(2,);
    expect(picker.dismiss(),).toBe(true,);
    expect(picker.isVisible(),).toBe(false,);
  });

  it("empty-string session tokens run anonymous", async () => {
    stubChats([],);
    const picker = new ChatPicker({
      sessionToken: "",
      onSelect: () => {},
    },);

    picker.show();
    await tick(2,);
    expect(picker.isVisible(),).toBe(true,);
  });

  it("loadChats unwraps the envelope and maps a failed fetch to its message", async () => {
    stubChats(CHATS,);
    expect(await loadChats("tok",),).toEqual({ ok: true, data: CHATS, },);

    setFetch(<T,>(): Promise<FetchResult<T>> =>
      Promise.resolve({
        ok: false,
        error: new Error("boom",),
        status: 500,
        headers: new Headers(),
      },)
    );

    expect(await loadChats("tok",),).toEqual({ ok: false, error: "HTTP 500", },);
  });

  it("shows CREATING_STATUS while the create call is in flight", async () => {
    stubChats(CHATS,);
    const { promise, resolve, } = Promise.withResolvers<void>();
    setCreateChat(async () => {
      await promise;
      return { ok: true, chatId: "new-1", };
    },);

    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    picker.handleInput("z",);
    picker.handleInput("e",);
    picker.handleInput("\r",);
    await tick();
    expect(stripRows(picker.render(60,),).join("\n",),).toContain(CREATING_STATUS,);
    expect(CREATING_STATUS,).toBe("Creating…",);

    resolve();
    await tick(4,);
    expect(picked,).toEqual(["new-1",],);
  });

  it("name -> template list -> Enter creates with the template id", async () => {
    stubChatsAndTemplates(CHATS, TEMPLATES,);
    const seen: { name: string; templateId?: string }[] = [];
    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    picker.handleInput("a",);
    picker.handleInput("b",);
    setCreateChat(async (options,) => {
      seen.push({ name: options.name, templateId: options.templateId, },);
      return { ok: true, chatId: "new-tmpl", };
    },);

    picker.handleInput("\r",);
    await tick();

    expect(picker.isTemplateStepOpen(),).toBe(true,);
    expect(stripRows(picker.render(60,),).join("\n",),).toContain(CREATE_TEMPLATE_STATUS,);

    picker.handleInput("\x1b[B",); // down to Visual Novel
    picker.handleInput("\r",);
    await tick(2,);

    expect(seen,).toEqual([{ name: "ab", templateId: "tmpl-vn", },],);
    expect(picked,).toEqual(["new-tmpl",],);
    expect(picker.isTemplateStepOpen(),).toBe(false,);
  });

  it("Esc at the template step creates without a template", async () => {
    stubChatsAndTemplates(CHATS, TEMPLATES,);
    const seen: { name: string; templateId?: string }[] = [];
    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    picker.handleInput("z",);
    setCreateChat(async (options,) => {
      seen.push({ name: options.name, templateId: options.templateId, },);
      return { ok: true, chatId: "new-plain", };
    },);

    picker.handleInput("\r",);
    await tick();

    expect(picker.isTemplateStepOpen(),).toBe(true,);
    picker.handleInput("\x1b",);
    await tick(2,);

    expect(seen,).toEqual([{ name: "z", templateId: undefined, },],);
    expect(picker.isTemplateStepOpen(),).toBe(false,);
  });

  it("template fetch failure still creates by name", async () => {
    setFetch(
      <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        if (url.endsWith("/api/v1/chat-setup-templates",)) {
          return Promise.resolve({
            ok: false,
            error: new Error("boom",),
            status: 500,
            headers: new Headers(),
          },);
        }

        return Promise.resolve({
          ok: true,
          data: { data: CHATS, } as T,
          status: 200,
          headers: new Headers(),
        },);
      },
    );

    const seen: { name: string; templateId?: string }[] = [];
    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    picker.handleInput("c",);
    picker.handleInput("q",);
    setCreateChat(async (options,) => {
      seen.push({ name: options.name, templateId: options.templateId, },);
      return { ok: true, chatId: "new-fallback", };
    },);

    picker.handleInput("\r",);
    await tick(2,);

    expect(picker.isTemplateStepOpen(),).toBe(false,);
    expect(seen,).toEqual([{ name: "q", templateId: undefined, },],);
    expect(picked,).toEqual(["new-fallback",],);
  });

  it("drops a stale earlier chat-list response that lands after a newer one", async () => {
    const older = Promise.withResolvers<FetchResult<{ data: ChatSummary[] }>>();
    const newer = Promise.withResolvers<FetchResult<{ data: ChatSummary[] }>>();
    let chatCalls = 0;
    setFetch(
      <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        if (url.endsWith("/api/v1/chat-setup-templates",)) {
          return Promise.resolve({ ok: true, data: [] as T, status: 200, headers: new Headers(), },);
        }

        chatCalls += 1;
        const pending = chatCalls === 1 ? older : newer;
        return pending.promise as Promise<FetchResult<T>>;
      },
    );

    const picker = build();
    picker.show();
    await tick(2,);
    void picker.refresh();
    await tick(2,);

    const newerChat: ChatSummary = { id: "22222222-2222-2222-2222-222222222222", name: "Beta", is_pinned: null, };
    newer.resolve({ ok: true, data: { data: [newerChat,], }, status: 200, headers: new Headers(), },);
    await tick(2,);
    expect(stripRows(picker.render(70,),).join("\n",),).toContain("Beta",);

    const olderChat: ChatSummary = { id: "11111111-1111-1111-1111-111111111111", name: "Alpha", is_pinned: null, };
    older.resolve({ ok: true, data: { data: [olderChat,], }, status: 200, headers: new Headers(), },);
    await tick(2,);
    const rendered = stripRows(picker.render(70,),).join("\n",);
    expect(rendered,).toContain("Beta",);
    expect(rendered,).not.toContain("Alpha",);
  });

  it("does not apply a chat-list response that lands after hide()", async () => {
    const pending = Promise.withResolvers<FetchResult<{ data: ChatSummary[] }>>();
    setFetch(
      <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        if (url.endsWith("/api/v1/chat-setup-templates",)) {
          return Promise.resolve({ ok: true, data: [] as T, status: 200, headers: new Headers(), },);
        }

        return pending.promise as Promise<FetchResult<T>>;
      },
    );

    const picker = build();
    picker.show();
    await tick(2,);
    picker.hide();
    pending.resolve({ ok: true, data: { data: CHATS, }, status: 200, headers: new Headers(), },);
    await tick(2,);

    expect(picker.isVisible(),).toBe(false,);
    expect(stripRows(picker.render(70,),).join("\n",),).not.toContain("Alpha",);
  });

  it("does not apply a templates response that lands after hide()", async () => {
    const pending = Promise.withResolvers<FetchResult<ChatPickerTemplate[]>>();
    let templateCalls = 0;
    setFetch(
      <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        if (url.endsWith("/api/v1/chat-setup-templates",)) {
          templateCalls += 1;
          const result = templateCalls === 1
            ? pending.promise
            : Promise.resolve({ ok: true, data: [] as ChatPickerTemplate[], status: 200, headers: new Headers(), },);

          return result as Promise<FetchResult<T>>;
        }

        return Promise.resolve({ ok: true, data: { data: CHATS, } as T, status: 200, headers: new Headers(), },);
      },
    );

    const picker = build();
    picker.show();
    await tick(2,);
    picker.hide();
    pending.resolve({ ok: true, data: TEMPLATES, status: 200, headers: new Headers(), },);
    await tick(2,);

    picker.show();
    await tick(2,);
    picker.handleInput("c",);
    picker.handleInput("x",);
    picker.handleInput("\r",);
    await tick(2,);

    // Templates never loaded for the visible session: plain name commit.
    expect(picker.isTemplateStepOpen(),).toBe(false,);
    expect(picker.isCreating(),).toBe(true,);
  });

  it("renders a loading row instead of a blank flash while the list loads", async () => {
    const pending = Promise.withResolvers<FetchResult<unknown>>();
    setFetch(
      <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
        (url.endsWith("/api/v1/chat-setup-templates",)
          ? Promise.resolve({ ok: true, data: [] as ChatPickerTemplate[], status: 200, headers: new Headers(), },)
          : pending.promise) as Promise<FetchResult<T>>,
    );

    const picker = build();
    picker.show();
    const whileLoading = stripRows(picker.render(60,),).join("\n",);
    expect(whileLoading,).toContain("Loading chats…",);
    expect(whileLoading,).not.toContain(NO_CHATS_MESSAGE,);

    pending.resolve({ ok: true, data: { data: CHATS, }, status: 200, headers: new Headers(), },);
    await tick(2,);
    expect(stripRows(picker.render(60,),).join("\n",),).toContain("Alpha",);
  });

  it("`/` filters by name or id, Esc clears, Enter keeps it applied", async () => {
    stubChats(CHATS,);
    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    picker.handleInput("/",);
    for (const key of ["b", "e", "t", "a",]) { picker.handleInput(key,); }
    const filtered = stripRows(picker.render(60,),).join("\n",);
    expect(filtered,).toContain("Beta",);
    expect(filtered,).not.toContain("Alpha",);
    expect(filtered,).toContain(FILTER_STATUS,);

    // Enter keeps the filter and hands the keys back to the list: the
    // cursor is clamped to the filtered rows, so Enter binds Beta.
    picker.handleInput("\r",);
    expect(stripRows(picker.render(60,),).join("\n",),).toContain("1 chat(s) | Enter: bind chat | /: filter",);
    picker.handleInput("\r",);
    expect(picked,).toEqual([CHATS[1]!.id,],);

    picker.handleInput("/",);
    picker.handleInput("\x1b",);
    expect(stripRows(picker.render(60,),).join("\n",),).toContain("Alpha",);
  });

  it("`p` flips the highlighted chat's pinned flag", async () => {
    const puts: { url: string; body: unknown }[] = [];
    setFetch(
      <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
        if (options?.method === "PUT") { puts.push({ url, body: options.body, },); }
        return Promise.resolve({
          ok: true,
          data: (url.endsWith("/api/v1/chat-setup-templates",) ? [] : { data: CHATS, }) as T,
          status: 200,
          headers: new Headers(),
        },);
      },
    );

    const picker = build();
    picker.show();
    await tick(2,);
    picker.handleInput("p",);
    await until(() => puts.length > 0);
    expect(puts[0]!.url,).toEndWith(CHATS[0]!.id,);
    // Alpha is not pinned, so the flip asks for true.
    expect(puts[0]!.body,).toEqual({ isPinned: true, },);
  });

  it("s toggles recent vs name sort and missing dates sort last", async () => {
    stubChats([
      { id: "11111111-1111-1111-1111-111111111111", name: "Zulu", updated_at: "2026-12-22T00:00:00Z", },
      { id: "22222222-2222-2222-2222-222222222222", name: "Alpha", updated_at: null, },
      { id: "33333333-3333-3333-3333-333333333333", name: "Mike", updated_at: "2026-12-21T00:00:00Z", },
    ],);

    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    let text = stripRows(picker.render(80,),).join("\n",);
    expect(text.indexOf("Zulu",),).toBeLessThan(text.indexOf("Mike",),);
    expect(text.indexOf("Mike",),).toBeLessThan(text.indexOf("Alpha",),);

    picker.handleInput("s",);
    text = stripRows(picker.render(80,),).join("\n",);
    expect(text.indexOf("Alpha",),).toBeLessThan(text.indexOf("Mike",),);
    expect(text.indexOf("Mike",),).toBeLessThan(text.indexOf("Zulu",),);
    expect(text,).toContain("s: sort name",);

    picker.handleInput("\r",);
    expect(picked,).toEqual(["22222222-2222-2222-2222-222222222222",],);

    picker.handleInput("s",);
    text = stripRows(picker.render(80,),).join("\n",);
    expect(text.indexOf("Zulu",),).toBeLessThan(text.indexOf("Mike",),);
  });

  it("Ctrl+P toggles selected metadata and tolerates missing fields", async () => {
    stubChats([
      {
        id: "11111111-1111-1111-1111-111111111111",
        name: "Alpha",
        type: "group",
        is_pinned: "pinned",
        updated_at: "2026-12-21T10:00:00Z",
      },
      { id: "22222222-2222-2222-2222-222222222222", name: "Beta", is_pinned: null, },
    ],);

    const picker = build();
    picker.show();
    await tick(2,);

    expect(stripRows(picker.render(80,),).join("\n",),).not.toContain("Selected",);
    picker.handleInput("\x10",);
    const full = stripRows(picker.render(80,),).join("\n",);
    expect(full,).toContain("Selected",);
    expect(full,).toContain("Type: group",);
    expect(full,).toContain("Pinned: pinned",);
    expect(full,).toContain("Updated: 2026-12-21T10:00:00Z",);

    picker.handleInput("\x1b[B",);
    const sparse = stripRows(picker.render(80,),).join("\n",);
    expect(sparse,).toContain("Name: Beta",);
    expect(sparse,).toContain("Type: (none)",);
    expect(sparse,).toContain("Pinned: not pinned",);
    expect(sparse,).toContain("Updated: (unknown)",);
    expect(sparse,).not.toContain("undefined",);
    expect(sparse,).not.toContain("null",);

    picker.handleInput("\x10",);
    expect(stripRows(picker.render(80,),).join("\n",),).not.toContain("Selected",);
  });

  it("formatChatRow shows type and updated date metadata", () => {
    const row = formatChatRow({
      id: "11111111-1111-1111-1111-111111111111",
      name: "Alpha",
      is_pinned: null,
      type: "group",
      updated_at: "2026-12-21T10:00:00Z",
    },);

    expect(row,).toContain("Alpha",);
    expect(row,).toContain("group",);
    expect(row,).toContain("2026-12-21",);
  });

  it("formatJoinableRow shows participant count and last active date", () => {
    const row = formatJoinableRow({
      chatId: "33333333-3333-3333-3333-333333333333",
      chatName: "Public room",
      participantCount: 3,
      lastActiveAt: "2026-12-20T10:00:00Z",
    },);

    expect(row,).toContain("Public room",);
    expect(row,).toContain("3p",);
    expect(row,).toContain("2026-12-20",);
  });

  it("m toggles to joinable mode and loads joinable chats", async () => {
    const joinable: JoinableChatSummary[] = [
      {
        chatId: "33333333-3333-3333-3333-333333333333",
        chatName: "Public room",
        participantCount: 2,
        lastActiveAt: "2026-12-21T00:00:00Z",
      },
    ];

    setFetch(<T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      if (url.endsWith("/api/v1/chats/joinable",)) {
        return Promise.resolve({ ok: true, data: { data: joinable, } as T, status: 200, headers: new Headers(), },);
      }

      return Promise.resolve({
        ok: true,
        data: (url.endsWith("/api/v1/chat-setup-templates",) ? [] : { data: CHATS, }) as T,
        status: 200,
        headers: new Headers(),
      },);
    },);

    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("m",);
    await tick(2,);

    expect(picker.getMode(),).toBe("joinable",);
    const rows = stripRows(picker.render(70,),).join("\n",);
    expect(rows,).toContain("Public room",);
    expect(rows,).toContain("joinable",);
  });

  it("Enter in joinable mode joins then selects the chat", async () => {
    const joinable: JoinableChatSummary[] = [
      {
        chatId: "33333333-3333-3333-3333-333333333333",
        chatName: "Public room",
        participantCount: 2,
        lastActiveAt: null,
      },
    ];

    setFetch(<T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      if (url.endsWith("/api/v1/chats/joinable",)) {
        return Promise.resolve({ ok: true, data: { data: joinable, } as T, status: 200, headers: new Headers(), },);
      }

      return Promise.resolve({
        ok: true,
        data: (url.endsWith("/api/v1/chat-setup-templates",) ? [] : { data: CHATS, }) as T,
        status: 200,
        headers: new Headers(),
      },);
    },);

    const calls: string[] = [];
    setJoinChat(async (chatId,) => {
      calls.push(chatId,);
      return { ok: true, };
    },);

    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);
    picker.handleInput("m",);
    await tick(2,);

    picker.handleInput("\r",);
    await tick(2,);

    expect(calls,).toEqual(["33333333-3333-3333-3333-333333333333",],);
    expect(picked,).toEqual(["33333333-3333-3333-3333-333333333333",],);
  });

  it("o opens open-by-id prompt and Enter selects typed id", async () => {
    stubChats(CHATS,);
    const picked: string[] = [];
    const picker = build((chatId,) => picked.push(chatId,));
    picker.show();
    await tick(2,);

    picker.handleInput("o",);
    expect(stripRows(picker.render(60,),).join("\n",),).toContain(OPEN_BY_ID_STATUS,);
    for (const ch of "abc123") { picker.handleInput(ch,); }
    picker.handleInput("\r",);
    await tick();

    expect(picked,).toEqual(["abc123",],);
  });

  it("Esc cancels open-by-id prompt without closing overlay", async () => {
    stubChats(CHATS,);
    const picker = build();
    picker.show();
    await tick(2,);

    picker.handleInput("o",);
    picker.handleInput("\x1b",);

    expect(picker.isVisible(),).toBe(true,);
    expect(stripRows(picker.render(60,),).join("\n",),).not.toContain(OPEN_BY_ID_STATUS,);
  });

  it("join failure degrades to footer status", async () => {
    const joinable: JoinableChatSummary[] = [
      {
        chatId: "33333333-3333-3333-3333-333333333333",
        chatName: "Public room",
        participantCount: 1,
        lastActiveAt: null,
      },
    ];

    setFetch(<T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      if (url.endsWith("/api/v1/chats/joinable",)) {
        return Promise.resolve({ ok: true, data: { data: joinable, } as T, status: 200, headers: new Headers(), },);
      }

      return Promise.resolve({
        ok: true,
        data: (url.endsWith("/api/v1/chat-setup-templates",) ? [] : { data: CHATS, }) as T,
        status: 200,
        headers: new Headers(),
      },);
    },);

    setJoinChat(async () => ({ ok: false, error: "nope", }));
    const picker = build();
    picker.show();
    await tick(2,);
    picker.handleInput("m",);
    await tick(2,);
    picker.handleInput("\r",);
    await tick(2,);

    expect(stripRows(picker.render(70,),).join("\n",),).toContain("Join failed: nope",);
  });
});
