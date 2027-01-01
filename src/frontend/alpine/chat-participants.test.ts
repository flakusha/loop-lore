import "./i18n.test-helper";
import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatParticipants, } from "./chat-participants";
import type { ChatState, } from "./types";

// ── Mock apiFetch (chat-participants imports htmx + i18n) ──
// i18n uses the REAL module via i18n.test-helper above — do NOT mock.module
// "./i18n" here: mock.module is process-global, so a t:key => key stub leaks
// into sibling test files (e.g. world-channels.test.ts) sharing the worker,
// making their toast assertions receive raw keys instead of resolved strings.
let fetchCalls: { url: string; opts: RequestInit }[] = [];
let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts: opts ?? {}, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return fetchHandler(url, opts ?? {},);
    },
  }),);
}

/**
 * @param status
 * @param body
 */
function mockFetch(status: number, body: unknown = {},) {
  fetchHandler = (_url, _opts,) => {
    if (status >= 400) {
      return Promise.reject(Object.assign(new Error(`HTTP ${status}`,), { status, body, },),);
    }

    if (status === 204) { return new Response(null, { status, },); }
    return Response.json(body, { status, },);
  };
}

interface Toast {
  type: string;
  message: string;
}

/**
 * @param overrides
 * @param overrides.activeChat
 * @param overrides.chatType
 * @param overrides.toasts
 */
function buildCtx(
  overrides: { activeChat?: string | null; chatType?: string; toasts?: Toast[] } = {},
): ChatState {
  const toasts: Toast[] = overrides.toasts ?? [];
  const base: Record<string, unknown> = {
    activeChat: overrides.activeChat === undefined ? "chat-1" : overrides.activeChat,
    currentChat: { id: "chat-1", type: overrides.chatType ?? "group", name: "Group", },
    _participants: [],
    _chatParticipants: [],
    _availableActors: [],
    _participantQuery: "",
    _participantsBusy: false,
    _selectedAddActorId: null,
    _selectedAddRole: "member",
    _turnOrder: null,
    messages: [{ id: "m1", role: "user", content: "hello", created_at: "", },],
    isGenerating: false,
    loadMessages: async () => {},
    $dispatch(event: string, detail: Record<string, unknown>,) {
      if (event === "show-toast") {
        toasts.push({ type: detail.type as string, message: detail.message as string, },);
      }
    },
  };

  // Preserve getters (isGroupChat, filteredAvailableActors) like the real
  // mergeReactiveSource — a plain spread would freeze them.
  for (const name of Object.getOwnPropertyNames(chatParticipants,)) {
    const desc = Object.getOwnPropertyDescriptor(chatParticipants, name,);
    if (!desc) { continue; }
    if ("value" in desc) { base[name] = desc.value; }
    else { Object.defineProperty(base, name, desc,); }
  }

  return base as unknown as ChatState;
}

afterEach(() => {
  fetchCalls = [];
  fetchHandler = null;
},);

describeOrSkip("chatParticipants", () => {
  describeOrSkip("loadParticipants", () => {
    test("populates _participants and syncs _chatParticipants for mentions", async () => {
      mockFetch(200, [
        {
          chat_id: "chat-1",
          actor_id: "a1",
          role_in_chat: "member",
          talkativity: 5,
          initiative: 0,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Alice",
          actor_type: "character",
        },
        {
          chat_id: "chat-1",
          actor_id: "a2",
          role_in_chat: "gm",
          talkativity: 8,
          initiative: 3,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Bob",
          actor_type: "character",
        },
      ],);

      const state = buildCtx();
      await chatParticipants.loadParticipants!.call(state,);
      expect(state._participants.length,).toBe(2,);
      expect(state._chatParticipants.length,).toBe(2,);
      expect(state._chatParticipants[0]?.actor_id,).toBe("a1",);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/participants",);
    });

    test("no-ops without an active chat", async () => {
      const state = buildCtx({ activeChat: null, },);
      await chatParticipants.loadParticipants!.call(state,);
      expect(fetchCalls,).toEqual([],);
    });

    test("ignores a stale response after switching chats mid-flight", async () => {
      let resolveFetch!: (res: Response,) => void;
      fetchHandler = () =>
        new Promise<Response>((resolve,) => {
          resolveFetch = resolve;
        },);

      const state = buildCtx();
      const pending = chatParticipants.loadParticipants!.call(state,);
      state.activeChat = "chat-2";
      resolveFetch(
        Response.json([{ actor_id: "a1", display_name: "Alice", actor_type: "character", },], { status: 200, },),
      );

      await pending;
      expect(state._participants,).toEqual([],);
      expect(state._chatParticipants,).toEqual([],);
    });
  },);

  describeOrSkip("loadAvailableActors", () => {
    test("skips loading for non-group chats", async () => {
      const state = buildCtx({ chatType: "direct", },);
      await chatParticipants.loadAvailableActors!.call(state,);
      expect(fetchCalls,).toEqual([],);
    });

    test("GETs /api/v1/actors for group chats", async () => {
      // GET /api/v1/actors answers with a { data: [...] } envelope.
      mockFetch(200, {
        data: [
          { id: "a3", display_name: "Carol", actor_type: "character", },
        ],
      },);

      const state = buildCtx();
      await chatParticipants.loadAvailableActors!.call(state,);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/actors",);
      expect(state._availableActors.length,).toBe(1,);
    });
  },);

  describeOrSkip("loadTurnOrder", () => {
    test("fetches and stores the group-chat turn order", async () => {
      mockFetch(200, {
        turnOrder: {
          strategy: "round_robin",
          currentActorId: "a1",
          nextActorId: "a2",
          order: [
            {
              actor_id: "a1",
              display_name: "Alice",
              actor_type: "character",
              talkativity: 5,
              isCurrent: true,
              isNext: false,
            },
            {
              actor_id: "a2",
              display_name: "Bob",
              actor_type: "character",
              talkativity: 7,
              isCurrent: false,
              isNext: true,
            },
          ],
        },
      },);

      const state = buildCtx();
      await chatParticipants.loadTurnOrder!.call(state,);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/turn-order",);
      expect(state._turnOrder?.strategy,).toBe("round_robin",);
      expect(state._turnOrder?.nextActorId,).toBe("a2",);
      expect(state._turnOrder?.order.length,).toBe(2,);
      expect(state._turnOrder?.order[0]?.isCurrent,).toBe(true,);
    });

    test("no-ops for non-group chats", async () => {
      const state = buildCtx({ chatType: "direct", },);
      await chatParticipants.loadTurnOrder!.call(state,);
      expect(fetchCalls,).toEqual([],);
    });

    test("ignores a stale response after switching chats mid-flight", async () => {
      let resolveFetch!: (res: Response,) => void;
      fetchHandler = () =>
        new Promise<Response>((resolve,) => {
          resolveFetch = resolve;
        },);

      const state = buildCtx();
      const pending = chatParticipants.loadTurnOrder!.call(state,);
      state.activeChat = "chat-2";
      resolveFetch(
        Response.json(
          { turnOrder: { strategy: "round_robin", currentActorId: "a1", nextActorId: "a2", order: [], }, },
          { status: 200, },
        ),
      );

      await pending;
      expect(state._turnOrder,).toBeNull();
    });
  },);

  describeOrSkip("addParticipant", () => {
    test("POSTs and reloads the participant list", async () => {
      mockFetch(201, { id: "a3", },);
      const reload = mock(async () => {},);
      const state = buildCtx();
      state.loadParticipants = reload as unknown as ChatState["loadParticipants"];
      await chatParticipants.addParticipant!.call(state, "a3", "guest",);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/participants",);
      expect(fetchCalls[0]?.opts.method,).toBe("POST",);
      expect(JSON.parse(fetchCalls[0]?.opts.body as string,),).toEqual({ actorId: "a3", role: "guest", },);
      expect(reload,).toHaveBeenCalled();
    });

    test("shows error toast on failure", async () => {
      mockFetch(403, { error: "forbidden", },);
      const toasts: Toast[] = [];
      const state = buildCtx({ toasts, },);
      await chatParticipants.addParticipant!.call(state, "a3",);
      expect(toasts[0]?.type,).toBe("error",);
    });
  },);

  describeOrSkip("removeParticipant", () => {
    test("DELETEs the participant", async () => {
      mockFetch(204, {},);
      const state = buildCtx();
      state._participants = [
        {
          chat_id: "chat-1",
          actor_id: "a1",
          role_in_chat: "member",
          talkativity: 5,
          initiative: 0,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Alice",
          actor_type: "character",
        },
      ] as unknown as ChatState["_participants"];

      await chatParticipants.removeParticipant!.call(state, "a1",);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/participants/a1",);
      expect(fetchCalls[0]?.opts.method,).toBe("DELETE",);
    });
  },);

  describeOrSkip("updateParticipantTalkativity", () => {
    test("PUTs a clamped talkativity value and updates local state", async () => {
      mockFetch(200, { ok: true, },);
      const state = buildCtx();
      state._participants = [
        {
          chat_id: "chat-1",
          actor_id: "a1",
          role_in_chat: "member",
          talkativity: 5,
          initiative: 0,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Alice",
          actor_type: "character",
        },
      ] as unknown as ChatState["_participants"];

      await chatParticipants.updateParticipantTalkativity!.call(state, "a1", 99,);
      expect(JSON.parse(fetchCalls[0]?.opts.body as string,),).toEqual({ talkativity: 10, },);
      expect(state._participants[0]?.talkativity,).toBe(10,);
    });
  },);

  describeOrSkip("updateParticipantInitiative", () => {
    test("PUTs the initiative value and updates local state", async () => {
      mockFetch(200, { ok: true, },);
      const state = buildCtx();
      state._participants = [
        {
          chat_id: "chat-1",
          actor_id: "a1",
          role_in_chat: "member",
          talkativity: 5,
          initiative: 0,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Alice",
          actor_type: "character",
        },
      ] as unknown as ChatState["_participants"];

      await chatParticipants.updateParticipantInitiative!.call(state, "a1", 7,);
      expect(JSON.parse(fetchCalls[0]?.opts.body as string,),).toEqual({ initiative: 7, },);
      expect(state._participants[0]?.initiative,).toBe(7,);
    });
  },);

  describeOrSkip("filteredAvailableActors", () => {
    test("excludes current members and filters by query", async () => {
      const state = buildCtx();
      state._participants = [
        {
          chat_id: "chat-1",
          actor_id: "a1",
          role_in_chat: "member",
          talkativity: 5,
          initiative: 0,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Alice",
          actor_type: "character",
        },
      ] as unknown as ChatState["_participants"];

      state._availableActors = [
        { id: "a1", display_name: "Alice", actor_type: "character", },
        { id: "a2", display_name: "Bob", actor_type: "character", },
        { id: "a3", display_name: "Carol", actor_type: "character", },
      ];

      state._participantQuery = "car";
      const result = state.filteredAvailableActors;
      expect(result.map((a,) => a.id),).toEqual(["a3",],);
    });

    test("keeps only LLM-driven rows for the assistant kind", () => {
      const state = buildCtx();
      state._availableActors = [
        { id: "a1", display_name: "Nova", actor_type: "character", agent_type: "ai", },
        { id: "a2", display_name: "Bob", actor_type: "character", agent_type: "none", },
      ];

      state._participantKind = "assistant";
      expect(state.filteredAvailableActors.map((a,) => a.id),).toEqual(["a1",],);
    });

    test("keeps only plain rows for the plain kind", () => {
      const state = buildCtx();
      state._availableActors = [
        { id: "a1", display_name: "Nova", actor_type: "character", agent_type: "ai", },
        { id: "a2", display_name: "Bob", actor_type: "character", agent_type: "none", },
      ];

      state._participantKind = "plain";
      expect(state.filteredAvailableActors.map((a,) => a.id),).toEqual(["a2",],);
    });

    test("the kind filter composes with the free-text filter", () => {
      const state = buildCtx();
      state._availableActors = [
        { id: "a1", display_name: "Nova", actor_type: "character", agent_type: "ai", },
        { id: "a2", display_name: "Bobby", actor_type: "character", agent_type: "none", },
      ];

      state._participantKind = "assistant";
      state._participantQuery = "bob";
      expect(state.filteredAvailableActors.map((a,) => a.id),).toEqual([],);

      state._participantKind = "plain";
      expect(state.filteredAvailableActors.map((a,) => a.id),).toEqual(["a2",],);
    });

    test("repeated reads with unchanged inputs return the cached array; changed inputs recompute", () => {
      const state = buildCtx();
      state._participants = [
        {
          chat_id: "chat-1",
          actor_id: "a1",
          role_in_chat: "member",
          talkativity: 5,
          initiative: 0,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Alice",
          actor_type: "character",
        },
      ] as unknown as ChatState["_participants"];

      state._availableActors = [
        { id: "a1", display_name: "Alice", actor_type: "character", },
        { id: "a2", display_name: "Bob", actor_type: "character", },
      ];

      const first = state.filteredAvailableActors;
      expect(state.filteredAvailableActors,).toBe(first,);
      expect(state.filteredAvailableActors.map((a,) => a.id),).toEqual(["a2",],);

      state._participantQuery = "bob";
      const second = state.filteredAvailableActors;
      expect(second,).not.toBe(first,);
      expect(second.map((a,) => a.id),).toEqual(["a2",],);
      expect(state.filteredAvailableActors,).toBe(second,);

      // A participants replacement invalidates the cache for both getters.
      const third = state.filteredAvailableActors;
      state._participants = [
        {
          chat_id: "chat-1",
          actor_id: "a2",
          role_in_chat: "member",
          talkativity: 5,
          initiative: 0,
          joined_at: "",
          last_read_message_id: null,
          impersonate_actor_id: null,
          persona_id: null,
          display_name: "Bob",
          actor_type: "character",
        },
      ] as unknown as ChatState["_participants"];

      expect(state.filteredAvailableActors,).not.toBe(third,);
      expect(state.filteredAvailableActors.map((a,) => a.id),).toEqual([],);
    });
  },);

  describeOrSkip("filteredParticipants", () => {
    const row = (actor_id: string, agent_type?: string | null,) => ({
      chat_id: "chat-1",
      actor_id,
      role_in_chat: "member",
      talkativity: 5,
      initiative: 0,
      joined_at: "",
      last_read_message_id: null,
      impersonate_actor_id: null,
      persona_id: null,
      display_name: actor_id,
      actor_type: "character",
      agent_type,
    });

    test("assistant keeps only the LLM-driven members", () => {
      const state = buildCtx();
      state._participants = [row("a1", "ai",), row("a2", "none",),] as unknown as ChatState["_participants"];

      state._memberKind = "assistant";
      expect(state.filteredParticipants.map((p,) => p.actor_id),).toEqual(["a1",],);
    });

    test("plain keeps human/plain members, including rows with null agent_type", () => {
      const state = buildCtx();
      state._participants = [
        row("a1", "ai",),
        row("a2", "none",),
        row("a3", null,),
        row("a4",),
      ] as unknown as ChatState["_participants"];

      state._memberKind = "plain";
      expect(state.filteredParticipants.map((p,) => p.actor_id),).toEqual(["a2", "a3", "a4",],);
    });

    test("all keeps every member regardless of agent_type", () => {
      const state = buildCtx();
      state._participants = [row("a1", "ai",), row("a2", null,),] as unknown as ChatState["_participants"];

      state._memberKind = "all";
      expect(state.filteredParticipants.length,).toBe(2,);
    });
  },);

  describeOrSkip("assistant-kind selection emission", () => {
    test("a filtered assistant row is emitted as the chosen participant", async () => {
      const state = buildCtx();
      state._availableActors = [
        { id: "nova", display_name: "Nova", actor_type: "narrator", agent_type: "ai", },
        { id: "bob", display_name: "Bob", actor_type: "character", agent_type: "none", },
      ];

      state._participantKind = "assistant";

      // Filter selection: only the LLM-driven row survives the assistant kind.
      const rows = state.filteredAvailableActors;
      expect(rows.map((a,) => a.id),).toEqual(["nova",],);

      fetchHandler = (_url: string, opts: RequestInit,) => {
        if (opts?.method === "POST") { return Response.json({ ok: true, }, { status: 200, },); }
        return Response.json([], { status: 200, },);
      };

      // The row the operator picked is the participant the picker emits.
      await state.addParticipant(rows[0]!.id,);

      const emitted = fetchCalls.find((call,) => call.opts?.method === "POST");
      expect(emitted?.url,).toBe("/api/v1/chats/chat-1/participants",);
      expect(JSON.parse(String(emitted?.opts?.body,),),).toEqual({
        actorId: "nova",
        role: "member",
      },);
    });
  },);

  describeOrSkip("actNow", () => {
    test("posts a non-streaming generate request for the actor using the last real message", async () => {
      const state = buildCtx();
      state.messages = [
        { id: "m1", role: "user", content: "hi", created_at: "", },
        { id: "tmp-1", role: "assistant", content: "", created_at: "", },
      ];

      let fetched = 0;
      state.loadMessages = async () => {
        fetched += 1;
      };

      mockFetch(200, { ok: true, },);
      await chatParticipants.actNow!.call(state, "a1",);

      expect(fetchCalls.length,).toBe(1,);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/generation/generate",);
      expect(fetchCalls[0]?.opts.method,).toBe("POST",);
      const body = JSON.parse(String(fetchCalls[0]?.opts.body,),);
      expect(body.chatId,).toBe("chat-1",);
      expect(body.parentMessageId,).toBe("m1",);
      expect(body.actorId,).toBe("a1",);
      expect(body.stream,).toBe(false,);
      expect(typeof body.idempotencyKey,).toBe("string",);
      expect(body.idempotencyKey.length,).toBeGreaterThan(0,);
      expect(fetched,).toBe(1,);
      expect(state._participantsBusy,).toBe(false,);
    });

    test("canActNow only allows character participants", () => {
      const state = buildCtx();
      const base = {
        chat_id: "chat-1",
        role_in_chat: "member",
        talkativity: 5,
        initiative: 0,
        joined_at: "",
        last_read_message_id: null,
        impersonate_actor_id: null,
        persona_id: null,
        display_name: "X",
      };

      expect(state.canActNow({ ...base, actor_id: "a1", actor_type: "character", },),).toBe(true,);
      expect(state.canActNow({ ...base, actor_id: "u1", actor_type: "user", },),).toBe(false,);
    });

    test("no-ops while generating or when there is no parent message", async () => {
      const generating = buildCtx();
      generating.isGenerating = true;
      await chatParticipants.actNow!.call(generating, "a1",);
      expect(fetchCalls,).toEqual([],);

      const empty = buildCtx();
      empty.messages = [];
      const toasts: Toast[] = [];
      empty.$dispatch = (event: string, detail: Record<string, unknown>,) => {
        if (event === "show-toast") {
          toasts.push({ type: detail.type as string, message: detail.message as string, },);
        }
      };

      await chatParticipants.actNow!.call(empty, "a1",);
      expect(fetchCalls,).toEqual([],);
      expect(toasts[0]?.type,).toBe("error",);
    });
  },);
},);
