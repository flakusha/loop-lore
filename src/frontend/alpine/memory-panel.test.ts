import { afterEach, beforeEach, describe, expect, test as bunTest, } from "bun:test";
import { memoryPanel, } from "./memory-panel";
import { loreEntryDraftFromMemory, } from "./memory-panel-core";
import type { ChatState, } from "./types";

// Serial: tests swap the module-level fetchHandler/fetchCalls mock state per
// test - --concurrent interleaving breaks the failure-path assertions.
const test = bunTest.serial;

// apiFetch is a browser global wired at runtime via globalThis.apiFetch — stub it.
const fetchCalls: { url: string; opts?: RequestInit }[] = [];
let fetchHandler: ((url: string, opts?: RequestInit,) => Response) | null = null;
const originalApiFetch = (globalThis as Record<string, unknown>).apiFetch;

/**
 * @param overrides
 */
function ctx(overrides: Record<string, unknown> = {},): ChatState {
  return {
    ...(memoryPanel as unknown as ChatState),
    _chatParticipants: [
      { actor_id: "char-1", name: "Char", display_name: "Char", actor_type: "character", },
    ],
    userRole: "user",
    userDisplayName: "Me",
    ...overrides,
  } as unknown as ChatState;
}

/**
 * @param status
 * @param body
 */
function mockFetch(status: number, body: unknown = {},) {
  fetchHandler = (_url: string, _opts?: RequestInit,) => Response.json(body, { status, },);
}

const localeHost = globalThis as unknown as { __localeStrings?: unknown };
let savedLocaleStrings: unknown;

beforeEach(() => {
  savedLocaleStrings = localeHost.__localeStrings;
  // This suite asserts raw i18n keys (no-catalog fallback); pin empty so a
  // catalog loaded by an earlier file in a shared-process run cannot leak in.
  localeHost.__localeStrings = {};
  fetchCalls.length = 0;
  fetchHandler = null;
  (globalThis as Record<string, unknown>).apiFetch = async (url: string | URL, opts?: RequestInit,) => {
    fetchCalls.push({ url: String(url,), opts, },);
    if (!fetchHandler) { return new Response("{}", { status: 500, },); }
    return fetchHandler(String(url,), opts ?? {},);
  };
},);

afterEach(() => {
  localeHost.__localeStrings = savedLocaleStrings;
  fetchHandler = null;
  (globalThis as Record<string, unknown>).apiFetch = originalApiFetch;
},);

// BUG-46fcedc: GET /actors/:id/memories serves the jsonPaginated envelope
// ({ data, pagination }) — the panel must read `data`, not `items`.
const sampleMemories = {
  data: [
    {
      id: "m1",
      content: "char memory",
      memory_type: "episodic",
      confidence: 1,
      importance: 5,
      keywords: "[]",
      pinned: false,
      scope: "character",
      created_at: "t",
    },
    {
      id: "m2",
      content: "assistant memory",
      memory_type: "semantic",
      confidence: 1,
      importance: 5,
      keywords: "[]",
      pinned: false,
      scope: "assistant",
      created_at: "t",
    },
    {
      id: "m3",
      content: "world memory",
      memory_type: "procedural",
      confidence: 1,
      importance: 5,
      keywords: "[]",
      pinned: false,
      scope: "world",
      created_at: "t",
    },
    {
      id: "m4",
      content: "legacy no-scope",
      memory_type: "episodic",
      confidence: 1,
      importance: 5,
      keywords: "[]",
      pinned: false,
      created_at: "t",
    },
  ],
};

describe("memoryPanel.loadMemories", () => {
  test("splits items into character/assistant/world by scope", async () => {
    mockFetch(200, sampleMemories,);
    const c = ctx();
    await c.loadMemories!();
    // m1 (character) + m4 (no scope → defaults to character)
    expect(c.memoryPanel!.characterMemories,).toHaveLength(2,);
    expect(c.memoryPanel!.characterMemories[0]!.id,).toBe("m1",);
    expect(c.memoryPanel!.assistantMemories,).toHaveLength(1,);
    expect(c.memoryPanel!.assistantMemories[0]!.id,).toBe("m2",);
    expect(c.memoryPanel!.worldMemories,).toHaveLength(1,);
    expect(c.memoryPanel!.worldMemories[0]!.id,).toBe("m3",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/actors/char-1/memories",);
  });

  test("resets all three tabs when no character actor resolves", async () => {
    const c = ctx({ _chatParticipants: [], },);
    await c.loadMemories!();
    expect(c.memoryPanel!.characterMemories,).toEqual([],);
    expect(c.memoryPanel!.assistantMemories,).toEqual([],);
    expect(c.memoryPanel!.worldMemories,).toEqual([],);
    expect(fetchCalls,).toEqual([],);
  });
});

describe("memoryPanel.createMemory", () => {
  test("POSTs scope matching the active tab and prepends to that tab", async () => {
    mockFetch(201, {
      id: "m5",
      content: "new",
      memory_type: "episodic",
      confidence: 1,
      importance: 5,
      keywords: "[]",
      scope: "assistant",
      created_at: "t",
    },);

    const c = ctx({
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "assistant",
        newMemoryContent: "  new memory  ",
        showCreateForm: true,
      },
    },);

    await c.createMemory!();
    expect(fetchCalls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toMatchObject({
      content: "new memory",
      scope: "assistant",
    },);

    expect(c.memoryPanel!.assistantMemories[0]!.id,).toBe("m5",);
    expect(c.memoryPanel!.newMemoryContent,).toBe("",);
  });
});

describe("memoryPanel.saveEditMemory", () => {
  test("PUTs the trimmed content and updates the entry in place", async () => {
    mockFetch(200, {},);
    const c = ctx({
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        characterMemories: [
          {
            id: "m1",
            content: "old",
            type: "episodic",
            confidence: 1,
            importance: 1,
            keywords: [],
            createdAt: "t",
            tokenCount: 1,
          },
        ],
        editingMemoryId: "m1",
        editMemoryContent: "  updated content  ",
      },
    },);

    await c.saveEditMemory!();
    expect(fetchCalls[0]!.url,).toBe("/api/v1/actors/char-1/memories/m1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("PUT",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toEqual({ content: "updated content", },);
    expect(c.memoryPanel!.characterMemories[0]!.content,).toBe("updated content",);
    expect(c.memoryPanel!.editingMemoryId,).toBeNull();
  });

  test("does nothing when no memory is being edited", async () => {
    const c = ctx();
    await c.saveEditMemory!();
    expect(fetchCalls,).toEqual([],);
  });
});

describe("memoryPanel world-tab write guard", () => {
  test("non-admin cannot start editing on the world tab", () => {
    const c = ctx({
      userRole: "user",
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "world",
        worldMemories: [
          { id: "w1", content: "lore", type: "fact", confidence: 1, importance: 1, keywords: [], createdAt: "t", },
        ],
      },
    },);

    c.startEditMemory!(c.memoryPanel!.worldMemories[0]!,);
    expect(c.memoryPanel!.editingMemoryId,).toBeNull();
    expect(c._canWriteActiveTab!(),).toBe(false,);
  });

  test("admin can write on the world tab", () => {
    const c = ctx({
      userRole: "admin",
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "world",
      },
    },);

    expect(c._canWriteActiveTab!(),).toBe(true,);
  });
});

describe("memoryPanel.rememberMessage", () => {
  test("POSTs the message content as a character memory with source link", async () => {
    mockFetch(201, { id: "m9", },);
    const c = ctx();
    await c.rememberMessage!("msg-1", "  the wizard is afraid of fire  ",);
    expect(fetchCalls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toMatchObject({
      content: "the wizard is afraid of fire",
      scope: "character",
      sourceMessageIds: ["msg-1",],
    },);
  });

  test("skips empty content without a request", async () => {
    const c = ctx();
    await c.rememberMessage!("msg-1", "   ",);
    expect(fetchCalls,).toEqual([],);
  });
});

describe("memoryPanel.toggleMemoryInChat", () => {
  test("re-including an excluded memory POSTs carry with the chat id", async () => {
    mockFetch(200, { data: [], pagination: { total: 0, page: 1, pageSize: 50, totalPages: 0, }, },);
    const c = ctx({
      activeChat: "chat-1",
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        characterMemories: [
          // A carried copy makes the chat selective; m2 (original, other chat) is out.
          {
            id: "copy-1",
            content: "in",
            type: "episodic",
            confidence: 1,
            importance: 1,
            keywords: [],
            createdAt: "t",
            sourceChatId: "chat-1",
          },
          { id: "m2", content: "out", type: "episodic", confidence: 1, importance: 1, keywords: [], createdAt: "t", },
        ],
      },
    },);

    await c.toggleMemoryInChat!(c.memoryPanel!.characterMemories[1]!,);
    const carry = fetchCalls.find((f,) => f.url.endsWith("/carry",));
    expect(carry,).toBeDefined();
    expect(JSON.parse(carry!.opts?.body as string,),).toEqual({ chatId: "chat-1", },);
  });

  test("excluding a legacy full-carry chat calls carry-except", async () => {
    mockFetch(200, { data: [], pagination: { total: 0, page: 1, pageSize: 50, totalPages: 0, }, },);
    const c = ctx({
      activeChat: "chat-1",
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        characterMemories: [
          { id: "m1", content: "c", type: "episodic", confidence: 1, importance: 1, keywords: [], createdAt: "t", },
        ],
      },
    },);

    await c.toggleMemoryInChat!(c.memoryPanel!.characterMemories[0]!,);
    const except = fetchCalls.find((f,) => f.url.endsWith("/carry-except",));
    expect(except,).toBeDefined();
    expect(JSON.parse(except!.opts?.body as string,),).toEqual({ chatId: "chat-1", excludeId: "m1", },);
  });

  test("removing a chat copy DELETEs the copy row", async () => {
    mockFetch(200, { data: [], pagination: { total: 0, page: 1, pageSize: 50, totalPages: 0, }, },);
    const c = ctx({
      activeChat: "chat-1",
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        characterMemories: [
          {
            id: "copy-1",
            content: "c",
            type: "episodic",
            confidence: 1,
            importance: 1,
            keywords: [],
            createdAt: "t",
            sourceChatId: "chat-1",
          },
        ],
      },
    },);

    await c.toggleMemoryInChat!(c.memoryPanel!.characterMemories[0]!,);
    const del = fetchCalls.find((f,) => f.opts?.method === "DELETE");
    expect(del?.url,).toBe("/api/v1/actors/char-1/memories/copy-1",);
  });
});

describe("memoryPanel review actions", () => {
  test("approveMemory PUTs reviewStatus committed and reloads", async () => {
    mockFetch(200, { data: [], pagination: { total: 0, page: 1, pageSize: 50, totalPages: 0, }, },);
    const c = ctx({
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
      },
    },);

    await c.approveMemory!("m1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/actors/char-1/memories/m1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("PUT",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toEqual({ reviewStatus: "committed", },);
    expect(fetchCalls.some((f,) => f.url.endsWith("/memories",)),).toBe(true,);
  });

  test("rejectMemory PUTs reviewStatus rejected", async () => {
    mockFetch(200, { data: [], pagination: { total: 0, page: 1, pageSize: 50, totalPages: 0, }, },);
    const c = ctx();
    await c.rejectMemory!("m1",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toEqual({ reviewStatus: "rejected", },);
  });

  test("skips when a request is already in flight", async () => {
    const c = ctx({
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        busy: true,
      },
    },);

    await c.rejectMemory!("m1",);
    expect(fetchCalls,).toEqual([],);
  });
});

describe("memoryPanel.getFilteredMemories", () => {
  /** @param searchQuery */
  function searchCtx(searchQuery: string,) {
    return ctx({
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        searchQuery,
        characterMemories: [
          {
            id: "m1",
            content: "Fire Magic",
            type: "episodic",
            confidence: 1,
            importance: 1,
            keywords: ["spell",],
            createdAt: "t",
          },
          {
            id: "m2",
            content: "Ice Wall",
            type: "episodic",
            confidence: 1,
            importance: 1,
            keywords: [],
            createdAt: "t",
          },
        ],
      },
    },);
  }

  test("returns every tab memory for an empty query", () => {
    const c = searchCtx("",);
    expect(c.getFilteredMemories!().map((m,) => m.id),).toEqual(["m1", "m2",],);
  });

  test("matches content case-insensitively", () => {
    const c = searchCtx("FIRE",);
    expect(c.getFilteredMemories!().map((m,) => m.id),).toEqual(["m1",],);
  });

  test("matches keywords as well as content", () => {
    const c = searchCtx("spell",);
    expect(c.getFilteredMemories!().map((m,) => m.id),).toEqual(["m1",],);
  });

  test("returns nothing when no memory matches", () => {
    const c = searchCtx("goblin",);
    expect(c.getFilteredMemories!(),).toEqual([],);
  });
});

describe("memoryPanel.deleteMemory", () => {
  /** @param opts */
  function deleteCtx(opts: { participants?: unknown[] } = {},) {
    return ctx({
      ...(opts.participants ? { _chatParticipants: opts.participants, } : {}),
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        characterMemories: [
          {
            id: "m1",
            content: "c",
            type: "episodic",
            confidence: 1,
            importance: 1,
            keywords: [],
            createdAt: "t",
            tokenCount: 3,
          },
        ],
      },
    },);
  }

  test("DELETEs the row and drops it from the active tab", async () => {
    mockFetch(200, {},);
    const c = deleteCtx();
    await c.deleteMemory!("m1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/actors/char-1/memories/m1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("DELETE",);
    expect(c.memoryPanel!.characterMemories,).toEqual([],);
    expect(c.memoryPanel!.tokensUsed,).toBe(0,);
  });

  test("removes the row locally when the API call throws", async () => {
    fetchHandler = () => {
      throw new Error("network down",);
    };

    const c = deleteCtx();
    await c.deleteMemory!("m1",);
    expect(c.memoryPanel!.characterMemories,).toEqual([],);
  });

  test("leaves the list untouched for an unknown id", async () => {
    mockFetch(200, {},);
    const c = deleteCtx();
    await c.deleteMemory!("nope",);
    expect(c.memoryPanel!.characterMemories,).toHaveLength(1,);
    expect(c.memoryPanel!.tokensUsed,).toBe(0,);
  });

  test("skips the request without a character participant", async () => {
    const c = deleteCtx({ participants: [], },);
    await c.deleteMemory!("m1",);
    expect(fetchCalls,).toEqual([],);
  });
});

describe("memoryPanel.toggleMemoryPin", () => {
  /** @param participants */
  function pinCtx(participants?: unknown[],) {
    return ctx({
      ...(participants ? { _chatParticipants: participants, } : {}),
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        characterMemories: [
          {
            id: "m1",
            content: "c",
            type: "episodic",
            confidence: 1,
            importance: 1,
            keywords: [],
            createdAt: "t",
            pinned: false,
          },
        ],
      },
    },);
  }

  test("PUTs the flipped pin state", async () => {
    mockFetch(200, {},);
    const c = pinCtx();
    await c.toggleMemoryPin!("m1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/actors/char-1/memories/m1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("PUT",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toEqual({ pinned: true, },);
    expect(c.memoryPanel!.characterMemories[0]!.pinned,).toBe(true,);
  });

  test("reverts the optimistic pin when the request throws", async () => {
    fetchHandler = () => {
      throw new Error("network down",);
    };

    const c = pinCtx();
    await c.toggleMemoryPin!("m1",);
    expect(c.memoryPanel!.characterMemories[0]!.pinned,).toBe(false,);
  });

  test("ignores an unknown memory id", async () => {
    mockFetch(200, {},);
    const c = pinCtx();
    await c.toggleMemoryPin!("nope",);
    expect(fetchCalls,).toEqual([],);
  });

  test("skips the request without a character participant", async () => {
    const c = pinCtx([],);
    await c.toggleMemoryPin!("m1",);
    expect(fetchCalls,).toEqual([],);
  });
});

describe("memoryPanel.startEditMemory allowed path", () => {
  test("admin seeds the edit id and content on the world tab", () => {
    const c = ctx({
      userRole: "admin",
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "world",
        worldMemories: [
          { id: "w1", content: "lore", type: "fact", confidence: 1, importance: 1, keywords: [], createdAt: "t", },
        ],
      },
    },);

    c.startEditMemory!(c.memoryPanel!.worldMemories[0]!,);
    expect(c.memoryPanel!.editingMemoryId,).toBe("w1",);
    expect(c.memoryPanel!.editMemoryContent,).toBe("lore",);
  });
});

describe("memoryPanel.createMemory failure paths", () => {
  /** @returns a context with a pending draft. */
  function draftCtx() {
    return ctx({
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        newMemoryContent: "keep me",
        showCreateForm: true,
      },
    },);
  }

  test("leaves the draft intact when the API rejects", async () => {
    mockFetch(500, {},);
    const c = draftCtx();
    await c.createMemory!();
    expect(c.memoryPanel!.newMemoryContent,).toBe("keep me",);
    expect(c.memoryPanel!.showCreateForm,).toBe(true,);
    expect(c.memoryPanel!.characterMemories,).toEqual([],);
  });

  test("leaves the draft intact when the request throws", async () => {
    fetchHandler = () => {
      throw new Error("network down",);
    };

    const c = draftCtx();
    await c.createMemory!();
    expect(c.memoryPanel!.newMemoryContent,).toBe("keep me",);
    expect(c.memoryPanel!.characterMemories,).toEqual([],);
  });
});

// BUG-formatmemorydate-throws-on-every-rendered-memory-row-never-s:
// memory-panel.html:209 calls formatMemoryDate(mem.createdAt), the method is
// declared on ChatState, but it was never spread onto the component — every
// rendered memory row threw `ReferenceError: formatMemoryDate is not defined`.
describe("memoryPanel.formatMemoryDate wiring", () => {
  test("is implemented on the component and formats ISO dates", () => {
    const c = ctx();
    expect(typeof c.formatMemoryDate,).toBe("function",);
    expect(c.formatMemoryDate!("2026-09-19T12:00:00.000Z",),).toBeTruthy();
  });

  test("returns an empty string for invalid timestamps", () => {
    const c = ctx();
    expect(c.formatMemoryDate!("not-a-date",),).toBe("",);
  });
});

// TASK-memory-to-lorebook-one-click-promote: the one-click promote surface —
// a character memory becomes a character-book lore entry via the EXISTING
// POST /api/v1/actors/:actorId/lore-entries route, behind an explicit
// user confirm(); name/keys are drafted from the memory content/keywords.
describe("loreEntryDraftFromMemory", () => {
  test("prefers the first keyword for the name and caps keys at 5", () => {
    const draft = loreEntryDraftFromMemory(
      { content: "The dragon guards the eastern bridge", keywords: ["dragon", "bridge", "k1", "k2", "k3", "k6",], },
    );

    expect(draft.name,).toBe("dragon",);
    expect(draft.keys,).toEqual(["dragon", "bridge", "k1", "k2", "k3",],);
  });

  test("falls back to a truncated content name and drops empty keywords", () => {
    const long = "x".repeat(60,);
    const draft = loreEntryDraftFromMemory(
      { content: `  ${long}  `, keywords: ["", "  ",], },
    );

    expect(draft.name,).toBe(`${"x".repeat(48,)}…`,);
    expect(draft.keys,).toBeUndefined();
  });

  test("uses the whole content as the name when it is short", () => {
    const draft = loreEntryDraftFromMemory({ content: "Short fact", keywords: [], },);
    expect(draft.name,).toBe("Short fact",);
  });
});

describe("memoryPanel.promoteMemoryToLore", () => {
  const mem = {
    id: "m1",
    content: "The dragon guards the eastern bridge",
    type: "semantic" as const,
    confidence: 1,
    importance: 1,
    keywords: ["dragon",],
    createdAt: "t",
  };

  /** @param overrides */
  function promoteCtx(overrides: Record<string, unknown> = {},) {
    return ctx({
      memoryPanel: {
        ...(memoryPanel.memoryPanel as object),
        activeTab: "character",
        ...overrides,
      },
    },);
  }

  test("POSTs a drafted lore entry to the existing route after confirm", async () => {
    (globalThis as Record<string, unknown>).confirm = () => true;
    mockFetch(201, { ok: true, },);
    const c = promoteCtx();
    await c.promoteMemoryToLore!(mem,);
    expect(fetchCalls,).toHaveLength(1,);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/actors/char-1/lore-entries",);
    expect(fetchCalls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(fetchCalls[0]!.opts?.body as string,),).toEqual({
      name: "dragon",
      content: "The dragon guards the eastern bridge",
      keys: ["dragon",],
    },);

    expect(c.memoryPanel!.error,).toBeNull();
    expect(c.memoryPanel!.busy,).toBe(false,);
  });

  test("skips non-character tabs", async () => {
    (globalThis as Record<string, unknown>).confirm = () => true;
    mockFetch(201, {},);
    const c = promoteCtx({ activeTab: "assistant", },);
    await c.promoteMemoryToLore!(mem,);
    expect(fetchCalls,).toEqual([],);
  });

  test("does nothing when the user declines the confirm dialog", async () => {
    (globalThis as Record<string, unknown>).confirm = () => false;
    const c = promoteCtx();
    await c.promoteMemoryToLore!(mem,);
    expect(fetchCalls,).toEqual([],);
    expect(c.memoryPanel!.error,).toBeNull();
  });

  test("surfaces a panel error when the route rejects", async () => {
    (globalThis as Record<string, unknown>).confirm = () => true;
    mockFetch(422, { message: "nope", },);
    const c = promoteCtx();
    await c.promoteMemoryToLore!(mem,);
    expect(c.memoryPanel!.error,).toBe("chats.promoteToLoreFailed",);
    expect(c.memoryPanel!.busy,).toBe(false,);
  });

  test("surfaces a panel error when the request throws", async () => {
    (globalThis as Record<string, unknown>).confirm = () => true;
    fetchHandler = () => {
      throw new Error("network down",);
    };

    const c = promoteCtx();
    await c.promoteMemoryToLore!(mem,);
    expect(c.memoryPanel!.error,).toBe("chats.promoteToLoreFailed",);
  });
});
