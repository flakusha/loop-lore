// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";

import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { readFileSync, } from "node:fs";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatPromptTemplate, } from "./chat-prompt-template";
import { promptSections, type PromptSectionsState, } from "./prompt-sections";
import type { PromptTemplateInfo, } from "./types";

const test = bunTest.serial;

const SECRET_SYSTEM = "TOP_SECRET_SYSTEM_PROMPT_CONTENT";
const SECRET_SECTION = "TOP_SECRET_SECTION_CONTENT";

interface Host extends PromptSectionsState {
  activeChat: string | null;
}

function fresh(activeChat: string | null = "chat-1",): Host {
  return { ...promptSections, activeChat, };
}

let fetchCalls: { url: string; opts: RequestInit }[] = [];
let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts: opts ?? {}, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return await fetchHandler(url, opts ?? {},);
    },
  }),);
}

function mockFetch(status: number, body: unknown = {},): void {
  fetchHandler = () => Response.json(body, { status, },);
}

afterEach(() => {
  fetchCalls = [];
  fetchHandler = null;
},);

describeOrSkip("promptSections.loadPromptSections", () => {
  test("returns early without a chat id", async () => {
    const host = fresh(null,);
    await host.loadPromptSections();
    expect(fetchCalls,).toEqual([],);
    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSectionsError,).toBeNull();
  });

  test("shows loading then stores sanitized metrics on success", async () => {
    let resolveFetch: ((res: Response,) => void) | null = null;
    const gate = Promise.withResolvers<Response>();
    fetchHandler = () => gate.promise;
    resolveFetch = gate.resolve;

    const host = fresh();
    const pending = host.loadPromptSections();
    expect(host._promptSectionsLoading,).toBe(true,);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/chats/chat-1/prompt-sections",);

    resolveFetch(Response.json({
      sections: [
        { name: "system", chars: 12, tokens: 3, dropped: false, content: SECRET_SECTION, },
        { name: "lore", chars: 40, tokens: 10, dropped: true, },
      ],
      total: 13,
      budget: 2048,
      prompt: SECRET_SYSTEM,
    },),);

    await pending;

    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSectionsError,).toBeNull();
    expect(host._promptSections,).toEqual({
      sections: [
        { name: "system", chars: 12, tokens: 3, dropped: false, },
        { name: "lore", chars: 40, tokens: 10, dropped: true, },
      ],
      total: 13,
      budget: 2048,
    },);

    expect(JSON.stringify(host._promptSections,),).not.toContain(SECRET_SYSTEM,);
    expect(JSON.stringify(host._promptSections,),).not.toContain(SECRET_SECTION,);
  });

  test("stores empty sections as a successful empty state", async () => {
    mockFetch(200, { sections: [], total: 0, budget: 1024, },);
    const host = fresh();
    await host.loadPromptSections();

    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSectionsError,).toBeNull();
    expect(host._promptSections,).toEqual({ sections: [], total: 0, budget: 1024, },);
  });

  test("sets error state on non-ok response and clears stale metrics", async () => {
    mockFetch(404, { message: "Chat not found", },);
    const host = fresh();
    host._promptSections = { sections: [], total: 0, budget: 1, };
    await host.loadPromptSections();

    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSections,).toBeNull();
    expect(host._promptSectionsError,).toBeTruthy();
  });

  test("sets error state on malformed payload and network failure", async () => {
    mockFetch(200, { sections: "bad", total: 1, budget: 2, },);
    const malformed = fresh();
    await malformed.loadPromptSections();
    expect(malformed._promptSections,).toBeNull();
    expect(malformed._promptSectionsError,).toBeTruthy();

    fetchHandler = () => {
      throw new Error("offline",);
    };

    const offline = fresh();
    await offline.loadPromptSections();
    expect(offline._promptSectionsLoading,).toBe(false,);
    expect(offline._promptSections,).toBeNull();
    expect(offline._promptSectionsError,).toBeTruthy();
  });

  test("manual refresh replaces stale metrics", async () => {
    mockFetch(200, { sections: [], total: 0, budget: 1024, },);
    const host = fresh();
    await host.loadPromptSections();

    mockFetch(200, {
      sections: [{ name: "system", chars: 11, tokens: 3, dropped: false, },],
      total: 3,
      budget: 4096,
    },);

    await host.loadPromptSections();

    expect(fetchCalls.length,).toBe(2,);
    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSections,).toEqual({
      sections: [{ name: "system", chars: 11, tokens: 3, dropped: false, },],
      total: 3,
      budget: 4096,
    },);
  });

  test("ignores refresh while a load is already in flight", async () => {
    let resolveFetch: ((response: Response,) => void) | undefined;
    fetchHandler = () =>
      new Promise<Response>((resolve,) => {
        resolveFetch = resolve;
      },);

    const host = fresh();
    const inFlight = host.loadPromptSections();

    expect(host._promptSectionsLoading,).toBe(true,);
    await host.loadPromptSections();
    expect(fetchCalls.length,).toBe(1,);

    resolveFetch?.(Response.json({ sections: [], total: 0, budget: 1024, },),);
    await inFlight;
    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSections,).toEqual({ sections: [], total: 0, budget: 1024, },);
  });

  test("loads a different chat while the first is in flight and keeps the newer result", async () => {
    const resolvers: ((response: Response,) => void)[] = [];
    fetchHandler = () =>
      new Promise<Response>((resolve,) => {
        resolvers.push(resolve,);
      },);

    const host = fresh("chat-a",);
    const first = host.loadPromptSections();
    host.activeChat = "chat-b";
    const second = host.loadPromptSections();

    expect(fetchCalls.map((call,) => call.url),).toEqual([
      "/api/v1/chats/chat-a/prompt-sections",
      "/api/v1/chats/chat-b/prompt-sections",
    ],);

    expect(host._promptSectionsLoading,).toBe(true,);

    resolvers[1]!(Response.json({ sections: [], total: 2, budget: 2048, },),);
    await second;
    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSections,).toEqual({ sections: [], total: 2, budget: 2048, },);

    resolvers[0]!(Response.json({ sections: [], total: 1, budget: 1024, },),);
    await first;
    expect(host._promptSections,).toEqual({ sections: [], total: 2, budget: 2048, },);
    expect(host._promptSectionsError,).toBeNull();
    expect(host._promptSectionsLoading,).toBe(false,);
  });

  test("a stale failure neither overwrites the newer result nor clears its loading state", async () => {
    const resolvers: ((response: Response,) => void)[] = [];
    fetchHandler = () =>
      new Promise<Response>((resolve,) => {
        resolvers.push(resolve,);
      },);

    const host = fresh("chat-a",);
    const first = host.loadPromptSections();
    host.activeChat = "chat-b";
    const second = host.loadPromptSections();

    resolvers[0]!(Response.json({ message: "gone", }, { status: 404, },),);
    await first;
    expect(host._promptSectionsLoading,).toBe(true,);
    expect(host._promptSectionsError,).toBeNull();
    expect(host._promptSections,).toBeNull();

    resolvers[1]!(Response.json({ sections: [], total: 3, budget: 4096, },),);
    await second;
    expect(host._promptSectionsLoading,).toBe(false,);
    expect(host._promptSectionsError,).toBeNull();
    expect(host._promptSections,).toEqual({ sections: [], total: 3, budget: 4096, },);
  });

  test("prompt settings template wires manual refresh to loader and disabled state", () => {
    const template = readFileSync(
      new URL("../../components/chat/chat-settings-modal/_prompt.html", import.meta.url,),
      "utf8",
    );

    expect(template,).toContain('data-testid="prompt-sections-refresh"',);
    expect(template,).toContain('@click="loadPromptSections()"',);
    expect(template,).toContain(':disabled="_promptSectionsLoading"',);
    expect(template,).toContain('t("chat.promptSections.refresh")',);
  });
},);

describeOrSkip("chatPromptTemplate prompt sections wiring", () => {
  test("composes prompt sections state into the chat store", () => {
    expect(chatPromptTemplate._promptSections,).toBeNull();
    expect(chatPromptTemplate._promptSectionsLoading,).toBe(false,);
    expect(chatPromptTemplate._promptSectionsError,).toBeNull();
    expect(typeof chatPromptTemplate.loadPromptSections,).toBe("function",);
  });
},);

interface TemplateHost extends PromptSectionsState {
  activeChat: string | null;
  _promptTemplate: PromptTemplateInfo | null;
  _promptLoading: boolean;
  _promptExpanded: boolean;
  _promptOverrideDraft: string;
  _promptOverrideSaving: boolean;
  loadPromptTemplate(): Promise<void>;
  savePromptOverride(): Promise<void>;
}

const TEMPLATE_INFO: PromptTemplateInfo = {
  purpose: "chat",
  prompt: "You are Ada.",
  source: "chat",
  characterName: "Ada",
  registryDefault: "default prompt",
  override: "Be terse",
  usingOverride: true,
  promptTemplateId: null,
  authorNoteOverride: null,
  authorNoteDefault: null,
  authorNote: null,
};

function freshTemplate(activeChat: string | null = "chat-1",) {
  const events: { event: string; detail: unknown }[] = [];
  const host = {
    ...chatPromptTemplate,
    activeChat,
    $dispatch: (event: string, detail?: unknown,) => {
      events.push({ event, detail, },);
    },
  } as unknown as TemplateHost;

  return { host, events, };
}

describeOrSkip("chatPromptTemplate.loadPromptTemplate", () => {
  test("no-ops without an active chat", async () => {
    const { host, } = freshTemplate(null,);
    await host.loadPromptTemplate();
    expect(fetchCalls,).toEqual([],);
    expect(host._promptLoading,).toBe(false,);
  });

  test("stores the resolved template and seeds the override draft", async () => {
    mockFetch(200, TEMPLATE_INFO,);
    const { host, } = freshTemplate();
    await host.loadPromptTemplate();
    expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/prompt-template",);
    expect(host._promptTemplate,).toEqual(TEMPLATE_INFO,);
    expect(host._promptOverrideDraft,).toBe("Be terse",);
    expect(host._promptLoading,).toBe(false,);
  });

  test("a null override seeds an empty draft", async () => {
    mockFetch(200, { ...TEMPLATE_INFO, override: null, usingOverride: false, },);
    const { host, } = freshTemplate();
    await host.loadPromptTemplate();
    expect(host._promptOverrideDraft,).toBe("",);
  });

  test("non-ok and network failures are swallowed without a template", async () => {
    mockFetch(404, { message: "gone", },);
    const missing = freshTemplate();
    await missing.host.loadPromptTemplate();
    expect(missing.host._promptTemplate,).toBeNull();
    expect(missing.host._promptLoading,).toBe(false,);

    fetchHandler = () => {
      throw new Error("offline",);
    };

    const offline = freshTemplate();
    await offline.host.loadPromptTemplate();
    expect(offline.host._promptTemplate,).toBeNull();
    expect(offline.host._promptLoading,).toBe(false,);
  });

  test("discards a response after the active chat switches mid-flight", async () => {
    const gate = Promise.withResolvers<Response>();
    fetchHandler = () => gate.promise;
    const { host, } = freshTemplate("chat-a",);
    const pending = host.loadPromptTemplate();
    expect(host._promptLoading,).toBe(true,);
    host.activeChat = "chat-b";
    gate.resolve(Response.json(TEMPLATE_INFO,),);
    await pending;
    expect(host._promptTemplate,).toBeNull();
    expect(host._promptOverrideDraft,).toBe("",);
    // The finally block must not clear the new chat's loading flag.
    expect(host._promptLoading,).toBe(true,);
  });
},);

describeOrSkip("chatPromptTemplate.savePromptOverride", () => {
  function routedSave(saveStatus: number,) {
    return (url: string, _opts: RequestInit,): Response => {
      if (url.endsWith("/prompt-template",)) { return Response.json(TEMPLATE_INFO,); }
      if (url.endsWith("/prompt-sections",)) { return Response.json({ sections: [], total: 0, budget: 1024, },); }
      return Response.json({}, { status: saveStatus, },);
    };
  }

  test("no-ops without a chat or while a save is in flight", async () => {
    const noChat = freshTemplate(null,);
    await noChat.host.savePromptOverride();
    expect(fetchCalls,).toEqual([],);

    const busy = freshTemplate();
    busy.host._promptOverrideSaving = true;
    await busy.host.savePromptOverride();
    expect(fetchCalls,).toEqual([],);
  });

  test("saves a trimmed override, reloads template + sections, toasts saved", async () => {
    fetchHandler = routedSave(200,);
    const { host, events, } = freshTemplate();
    host._promptOverrideDraft = "  Be terse  ";
    await host.savePromptOverride();
    const put = fetchCalls.find((c,) => c.opts.method === "PUT");
    expect(put?.url,).toBe("/api/v1/chats/chat-1",);
    expect(JSON.parse(String(put?.opts.body,),),).toEqual({ promptOverride: "Be terse", },);
    expect(fetchCalls.map((c,) => c.url),).toContain("/api/v1/chats/chat-1/prompt-template",);
    expect(fetchCalls.map((c,) => c.url),).toContain("/api/v1/chats/chat-1/prompt-sections",);
    expect(events,).toEqual([{
      event: "show-toast",
      detail: { type: "success", message: "Prompt override saved", },
    },],);

    expect(host._promptOverrideSaving,).toBe(false,);
  });

  test("a blank draft clears the override with null", async () => {
    fetchHandler = routedSave(200,);
    const { host, events, } = freshTemplate();
    host._promptOverrideDraft = "   ";
    await host.savePromptOverride();
    const put = fetchCalls.find((c,) => c.opts.method === "PUT");
    expect(JSON.parse(String(put?.opts.body,),),).toEqual({ promptOverride: null, },);
    expect(events,).toEqual([{
      event: "show-toast",
      detail: { type: "success", message: "Prompt override cleared", },
    },],);
  });

  test("a non-ok save toasts an error and does not reload", async () => {
    fetchHandler = routedSave(500,);
    const { host, events, } = freshTemplate();
    host._promptOverrideDraft = "Be terse";
    await host.savePromptOverride();
    expect(fetchCalls.length,).toBe(1,);
    expect(events,).toEqual([{
      event: "show-toast",
      detail: { type: "error", message: "Failed to save prompt override", },
    },],);

    expect(host._promptOverrideSaving,).toBe(false,);
  });

  test("a thrown save toasts an error and resets the saving flag", async () => {
    fetchHandler = () => {
      throw new Error("offline",);
    };

    const { host, events, } = freshTemplate();
    host._promptOverrideDraft = "Be terse";
    await host.savePromptOverride();
    expect(events,).toEqual([{
      event: "show-toast",
      detail: { type: "error", message: "Failed to save prompt override", },
    },],);

    expect(host._promptOverrideSaving,).toBe(false,);
  });
},);
