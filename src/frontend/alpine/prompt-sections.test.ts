// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";

import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatPromptTemplate, } from "./chat-prompt-template";
import { promptSections, type PromptSectionsState, } from "./prompt-sections";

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
},);

describeOrSkip("chatPromptTemplate prompt sections wiring", () => {
  test("composes prompt sections state into the chat store", () => {
    expect(chatPromptTemplate._promptSections,).toBeNull();
    expect(chatPromptTemplate._promptSectionsLoading,).toBe(false,);
    expect(chatPromptTemplate._promptSectionsError,).toBeNull();
    expect(typeof chatPromptTemplate.loadPromptSections,).toBe("function",);
  });
},);
