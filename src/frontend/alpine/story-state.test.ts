import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { buildStoryConfigPayload, seedStoryConfig, } from "./story-state";
import type { StoryStateComponent, } from "./story-state";

// Serial: tests share the module-level subscription state — --concurrent interleaving breaks them.
const test = bunTest.serial;

// ── Mock apiFetch (must override the real one set by htmx.ts at import) ──
let fetchCalls: { url: string; opts: RequestInit }[] = [];
let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;
const realAlpine = (globalThis as { Alpine?: unknown }).Alpine;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts: opts ?? {}, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      const response = await fetchHandler(url, opts ?? {},);
      if (!response.ok) {
        const text = await response.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text,);
        } catch {
          // plain-text body stays as-is
        }

        throw Object.assign(new Error(`HTTP ${response.status}`,), { status: response.status, body, },);
      }

      return response;
    },
  }),);
}

/**
 * @param status
 * @param body
 */
function mockFetch(status: number, body: unknown,): void {
  fetchHandler = () => Response.json(body, { status, },);
}

/** */
function makeState(): StoryStateComponent {
  return (globalThis as unknown as Record<string, () => StoryStateComponent>).storyState!();
}

// ── Fake EventSource (the SSE subscription the panel opens) ──
class FakeEventSource {
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 1;
  listeners = new Map<string, ((event: { data?: string },) => void)[]>();
  constructor() {
    FakeEventSource.instances.push(this,);
  }
  addEventListener(type: string, cb: (event: { data?: string },) => void,) {
    const list = this.listeners.get(type,) ?? [];
    list.push(cb,);
    this.listeners.set(type, list,);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  emit(type: string,) {
    for (const cb of this.listeners.get(type,) ?? []) { cb({ data: "{}", },); }
  }
}

const realEventSource = (globalThis as { EventSource?: unknown }).EventSource;

afterEach(() => {
  fetchCalls = [];
  fetchHandler = null;
  (globalThis as { Alpine?: unknown }).Alpine = realAlpine;
  (globalThis as { EventSource?: unknown }).EventSource = realEventSource;
  FakeEventSource.instances = [];
},);

describeOrSkip("storyState", () => {
  describeOrSkip("derived state", () => {
    test("qualityClass tiers: good ≥70, mid ≥40, low below", () => {
      const s = makeState();
      expect(s.qualityClass(85,),).toBe("is-good",);
      expect(s.qualityClass(70,),).toBe("is-good",);
      expect(s.qualityClass(55,),).toBe("is-mid",);
      expect(s.qualityClass(40,),).toBe("is-mid",);
      expect(s.qualityClass(12,),).toBe("is-low",);
    });

    test("questProgressPct clamps to 0..100", () => {
      const s = makeState();
      expect(s.questProgressPct({ progress: 50, } as never,),).toBe(50,);
      expect(s.questProgressPct({ progress: -5, } as never,),).toBe(0,);
      expect(s.questProgressPct({ progress: 120, } as never,),).toBe(100,);
      expect(s.questProgressPct({ progress: 49.6, } as never,),).toBe(50,);
    });

    test("questProgressPct is a share of target when a target exists", () => {
      const s = makeState();
      expect(s.questProgressPct({ progress: 3, target: 10, } as never,),).toBe(30,);
      expect(s.questProgressPct({ progress: 20, target: 10, } as never,),).toBe(100,);
    });

    test("questMilestones parses narrative hooks and drops malformed entries", () => {
      const s = makeState();
      const quest = {
        progress: 4,
        narrative_hooks: JSON.stringify([
          { progress: 5, narrative: "Halfway there", },
          { progress: "6", narrative: "bad", },
        ],),
      } as never;

      expect(s.questMilestones(quest,),).toEqual([{ progress: 5, narrative: "Halfway there", },],);
      expect(s.questMilestones({ progress: 0, } as never,),).toEqual([],);
    });

    test("questRewardChips lists xp and item rewards", () => {
      const s = makeState();
      const quest = {
        progress: 0,
        rewards: JSON.stringify({ xp: 100, items: [{ itemId: "gem", quantity: 2, },], },),
      } as never;

      expect(s.questRewardChips(quest,),).toEqual(["+100 XP", "gem ×2",],);
      expect(s.questRewardChips({ progress: 0, } as never,),).toEqual([],);
    });

    test("quest derivations degrade on non-array rewards/hooks payloads", () => {
      const s = makeState();
      // quests.rewards / quests.narrative_hooks / story_turns.quest_progress
      // store whatever JSON the quest create/patch body (or the LLM quest
      // extractor) carried — no server-side shape validation — so a scalar /
      // array / null / unparseable column must yield no rows instead of
      // throwing inside the panel's x-for render.
      for (const raw of ["{}", "[]", "null", '"nope"', "5", "{{{",]) {
        expect(s.questMilestones({ progress: 0, narrative_hooks: raw, } as never,),).toEqual([],);
        expect(s.questRewardChips({ progress: 0, rewards: raw, } as never,),).toEqual([],);
        expect(s._parseQuestBanners(raw,),).toEqual([],);
      }

      const badItems = '{"items":{}}';
      expect(s.questRewardChips({ progress: 0, rewards: badItems, } as never,),).toEqual([],);
      const partialItem = '{"items":[{"itemId":1}]}';
      expect(s.questRewardChips({ progress: 0, rewards: partialItem, } as never,),).toEqual([],);
      // Array payloads whose ELEMENTS are null/scalars must also degrade — the
      // `Array.isArray` guard only covers the container, so a bare `[null]`
      // would still throw on the element property read.
      for (const raw of ["[null]", "[5]", "[{}]",]) {
        expect(s.questMilestones({ progress: 0, narrative_hooks: raw, } as never,),).toEqual([],);
        expect(s._parseQuestBanners(raw,),).toEqual([],);
      }

      expect(s.questRewardChips({ progress: 0, rewards: '{"items":[null]}', } as never,),).toEqual([],);
    });

    test("turnForMessage looks up by parent message id, null when absent", () => {
      const s = makeState();
      s.turnMeta["msg-1"] = { turnNumber: 3, qualityScore: 88, promptSent: "go", status: "completed", };
      expect(s.turnForMessage("msg-1",),).toEqual({
        turnNumber: 3,
        qualityScore: 88,
        promptSent: "go",
        status: "completed",
      },);

      expect(s.turnForMessage("nope",),).toBeNull();
    });

// hint: Structural and logic conflict. Both design and behavior differ.

    test("active/offered/completed splits the log, offers, and history", () => {
      const s = makeState();
      s.quests = [
        { id: "a", status: "active", } as never,
        { id: "o", status: "offered", } as never,
        { id: "c", status: "completed", } as never,
        { id: "f", status: "failed", } as never,
      ];

      expect(s.activeQuests().map((q,) => q.id),).toEqual(["a",],);
      expect(s.offeredQuests().map((q,) => q.id),).toEqual(["o",],);
      expect(s.completedQuests().map((q,) => q.id),).toEqual(["c",],);
    });
  },);

  describeOrSkip("_parseQuestBanners", () => {
    test("parses quest_name/progress entries (progress is 0-100)", () => {
      const s = makeState();
      const banners = s._parseQuestBanners(JSON.stringify([
        { quest_name: "Slay the dragon", progress: 50, },
        { questName: "Find the relic", progress: 100, },
      ],),);

      expect(banners,).toEqual([
        { questName: "Slay the dragon", progress: 50, },
        { questName: "Find the relic", progress: 100, },
      ],);
    });

    test("skips entries without numeric progress; tolerates garbage", () => {
      const s = makeState();
      expect(s._parseQuestBanners(JSON.stringify([{ quest_name: "x", },],),),).toEqual([],);
      expect(s._parseQuestBanners("not json",),).toEqual([],);
      // Type-mismatch: quest_name present but not a string must fall back
      // to "Quest" rather than passing the wrong type through.
      expect(s._parseQuestBanners(JSON.stringify([{ quest_name: 42, progress: 5, },],),),).toEqual([
        { questName: "Quest", progress: 5, },
      ],);
    });
  },);

  describeOrSkip("_loadChat", () => {
    test("detects story mode from mode field and loads world name", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      mockFetch(200, { mode: "story", world_id: "world-1", gm_config: null, },);
      await s._loadChat();
      expect(s.isStoryMode,).toBe(true,);
      // Second fetch: world name.
      expect(fetchCalls[1]?.url,).toBe("/api/v1/worlds/world-1",);
    });

    test("detects story mode from gm_config.storyMode", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      mockFetch(200, { mode: "direct", world_id: null, gm_config: JSON.stringify({ storyMode: true, },), },);
      await s._loadChat();
      expect(s.isStoryMode,).toBe(true,);
    });

    test("stays non-story when neither signal is present", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      mockFetch(200, { mode: "direct", world_id: null, gm_config: "{}", },);
      await s._loadChat();
      expect(s.isStoryMode,).toBe(false,);
    });

    test("keeps isStoryMode false when the chat fetch fails", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as { _activeChatId(): string | null })._activeChatId = () => "chat-1";
      mockFetch(500, {},);
      await s.refresh();
      expect(s.isStoryMode,).toBe(false,);
    });
  },);

  describeOrSkip("_loadTurns", () => {
    test("indexes turns by parent message id and derives latest-turn state", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      mockFetch(200, {
        data: [
          {
            id: "t1",
            turn_number: 1,
            parent_message_id: "msg-1",
            actor_id: "a1",
            prompt_sent: "GM: enter the cave",
            quality_score: 92,
            status: "completed",
            quest_progress: "[]",
          },
          {
            id: "t2",
            turn_number: 2,
            parent_message_id: "msg-2",
            actor_id: "a2",
            prompt_sent: "",
            quality_score: null,
            status: "pending",
            quest_progress: "[]",
          },
        ],
      },);

      await s._loadTurns();
      expect(s.turnMeta["msg-1"],).toEqual({
        turnNumber: 1,
        qualityScore: 92,
        promptSent: "GM: enter the cave",
        status: "completed",
      },);

      expect(s.turnNumber,).toBe(2,);
      expect(s.running,).toBe(true,);
      expect(s.promptSent,).toBe("",);
    });

    test("resets state when no turns exist", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      s.turnNumber = 5;
      s.running = true;
      mockFetch(200, { data: [], },);
      await s._loadTurns();
      expect(s.turnNumber,).toBeNull();
      expect(s.running,).toBe(false,);
      expect(s.banners,).toEqual([],);
    });
  },);

  describeOrSkip("_loadQuests", () => {
    test("stores quest rows from the world quests endpoint", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _worldId: string | null })._worldId = "world-1";
      mockFetch(200, {
        data: [{ id: "q1", name: "Slay the dragon", type: "composite", status: "active", progress: 50, },],
      },);

      await s._loadQuests();
      expect(s.quests.length,).toBe(1,);
      expect(s.quests[0]?.name,).toBe("Slay the dragon",);
    });

    test("walks every quest page — a quest past page 1 is still in the store", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _worldId: string | null })._worldId = "world-1";
      const rows = (n: number, size: number,) =>
        Array.from({ length: size, }, (_, i,) => ({
          id: `q${n}-${i}`,
          name: `Quest ${n}-${i}`,
          type: "collection",
          status: "active",
          progress: 0,
        }),);

      // Page 1 comes back exactly full, so a single ?pageSize=100 request
      // looked like the whole log. The server reports 101 rows and page 2
      // holds the rest, including active quest `q-final` that a capped
      // client never saw — silent truncation, no error and no empty state.
      fetchHandler = (url,) => {
        const n = Number(new URL(url, "http://x",).searchParams.get("page",) ?? "1",);
        const data = n === 1 ? rows(1, 100,) : [{ ...rows(2, 1,)[0], id: "q-final", name: "Final boss", },];
        return Response.json({ data, pagination: { total: 101, page: n, pageSize: 100, }, },);
      };

      await s._loadQuests();
      expect(fetchCalls.length,).toBe(2,);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/worlds/world-1/quests?pageSize=100&page=1",);
      expect(fetchCalls[1]?.url,).toBe("/api/v1/worlds/world-1/quests?pageSize=100&page=2",);
      expect(s.quests.length,).toBe(101,);
      expect(s.quests.some((q,) => q.id === "q-final"),).toBe(true,);
    });

    test("no-ops without a world id", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _worldId: string | null })._worldId = null;
      await s._loadQuests();
      expect(fetchCalls,).toEqual([],);
    });
  },);

  describeOrSkip("_loadParticipants", () => {
    test("maps participants to turn order with GM role", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      mockFetch(200, [
        { actor_id: "gm-1", name: "GM", display_name: "Narrator", actor_type: "assistant", },
        { actor_id: "p-1", name: "Hero", display_name: null, actor_type: "character", },
      ],);

      await s._loadParticipants();
      expect(s.actors,).toEqual([
        { id: "gm-1", name: "Narrator", type: "assistant", role: "gm", isActive: true, order: 0, },
        { id: "p-1", name: "Hero", type: "character", role: "player", isActive: false, order: 1, },
      ],);

      expect(s.nextActorName,).toBe("Narrator",);
    });
  },);

  describeOrSkip("_loadWorldState", () => {
    test("parses location state + NPCs, tolerating shape drift", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _locationId: string | null })._locationId = "loc-1";
      (s as unknown as { _worldId: string | null })._worldId = "world-1";
      let call = 0;
      fetchHandler = (_url, _opts,) => {
        call++;
        if (call === 1) {
          return Response.json({
            id: "loc-1",
            state: {
              time_of_day: "night",
              weather: "rain",
              atmosphere: "tense",
              description_override: "dark cave",
            },
          }, { status: 200, },);
        }

        return Response.json([{ actorId: "a1", displayName: "Goblin", },], { status: 200, },);
      };

      await s._loadWorldState();
      expect(s.worldState.timeOfDay,).toBe("night",);
      expect(s.worldState.weather,).toBe("rain",);
      expect(s.worldState.atmosphere,).toBe("tense",);
      expect(s.worldState.description,).toBe("dark cave",);
      expect(s.worldState.npcs,).toEqual([{ actorId: "a1", displayName: "Goblin", },],);
    });

    test("falls back to the raw row when there is no nested state", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _locationId: string | null })._locationId = "loc-1";
      (s as unknown as { _worldId: string | null })._worldId = null;
      mockFetch(200, { id: "loc-1", time_of_day: "dawn", weather: null, atmosphere: null, },);
      await s._loadWorldState();
      expect(s.worldState.timeOfDay,).toBe("dawn",);
    });
  },);

  describeOrSkip("controls", () => {
    test("togglePause flips running on success", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      s.running = true;
      mockFetch(200, { ok: true, },);
      await s.togglePause();
      expect(s.running,).toBe(false,);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/story/pause",);
    });

    test("togglePause notifies instead of toggling on failure", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      s.running = true;
      const toasts: string[] = [];
      s.notify = (message: string,) => {
        toasts.push(message,);
      };

      mockFetch(404, { message: "wiring pending", },);
      await s.togglePause();
      expect(s.running,).toBe(true,);
      expect(toasts[0],).toBe("wiring pending",);
    });

    test("createQuest POSTs and reloads quests", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _worldId: string | null })._worldId = "world-1";
      let call = 0;
      fetchHandler = (_url, _opts,) => {
        call++;
        if (call === 1) { return Response.json({ id: "q-new", }, { status: 201, },); }
        return Response.json({
          data: [{ id: "q-new", name: "Side quest", type: "composite", status: "active", progress: 0, },],
        }, { status: 200, },);
      };

      await s.createQuest("Side quest",);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/worlds/world-1/quests",);
      expect(fetchCalls[0]?.opts.method,).toBe("POST",);
      expect(JSON.parse(fetchCalls[0]?.opts.body as string,),).toEqual({ name: "Side quest", type: "composite", },);
      expect(s.quests[0]?.id,).toBe("q-new",);
    });

    test("createQuest ignores blank names", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _worldId: string | null })._worldId = "world-1";
      await s.createQuest(" ".repeat(3,),);
      expect(fetchCalls,).toEqual([],);
    });

    test("acceptQuest POSTs accept and reloads the quests", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _worldId: string | null })._worldId = "world-1";
      let call = 0;
      fetchHandler = (_url, _opts,) => {
        call++;
        if (call === 1) { return Response.json({ accepted: true, }, { status: 200, },); }
        return Response.json({
          data: [{ id: "o1", name: "Offer", type: "social", status: "active", progress: 0, },],
        }, { status: 200, },);
      };

      await s.acceptQuest("o1",);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/quests/o1/accept",);
      expect(fetchCalls[0]?.opts.method,).toBe("POST",);
      expect(s.quests.map((q,) => q.id),).toEqual(["o1",],);
    });

    test("acceptQuest POSTs accept with optional assignee and reloads quests", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      (s as unknown as { _worldId: string | null })._worldId = "world-1";
      let call = 0;
      fetchHandler = (_url, _opts,) => {
        call++;
        if (call === 1) {
          return Response.json({ quest: { id: "q1", status: "active", }, accepted: true, }, { status: 200, },);
        }

        return Response.json({
          data: [{ id: "q1", name: "Offered quest", type: "collection", status: "active", progress: 0, },],
        }, { status: 200, },);
      };

      await s.acceptQuest("q1", "hero-1",);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/quests/q1/accept",);
      expect(fetchCalls[0]?.opts.method,).toBe("POST",);
      expect(JSON.parse(fetchCalls[0]?.opts.body as string,),).toEqual({ assigneeActorId: "hero-1", },);
      expect(s.quests[0]?.status,).toBe("active",);
    });

    test("deleteQuest removes locally on success", async () => {
      const s = makeState();
      s.chatId = "chat-1";
      s.quests = [{ id: "q1", name: "A", type: "composite", status: "active", progress: 10, },];
      mockFetch(200, { ok: true, },);
      await s.deleteQuest("q1",);
      expect(fetchCalls[0]?.url,).toBe("/api/v1/quests/q1",);
      expect(fetchCalls[0]?.opts.method,).toBe("DELETE",);
      expect(s.quests,).toEqual([],);
    });
  },);

  describeOrSkip("refresh", () => {
    test("no-ops without an active chat", async () => {
      const s = makeState();
      (s as { _activeChatId(): string | null })._activeChatId = () => null;
      await s.refresh();
      expect(fetchCalls,).toEqual([],);
      expect(s.loading,).toBe(false,);
    });

    test("skips story loads when the chat is not in story mode", async () => {
      const s = makeState();
      (s as { _activeChatId(): string | null })._activeChatId = () => "chat-1";
      let call = 0;
      fetchHandler = (_url, _opts,) => {
        call++;
        if (call === 1) {
          return Response.json({ mode: "direct", world_id: null, gm_config: "{}", }, {
            status: 200,
          },);
        }

        return Response.json({ name: "World", }, { status: 200, },);
      };

      await s.refresh();
      expect(s.isStoryMode,).toBe(false,);
      expect(call,).toBe(1,);
    });

    test("loads all story resources for a story chat", async () => {
      const s = makeState();
      (s as { _activeChatId(): string | null })._activeChatId = () => "chat-1";
      let call = 0;
      fetchHandler = (_url, _opts,) => {
        call++;
        switch (call) {
          case 1: {
            return Response.json(
              { mode: "story", world_id: "world-1", current_location_id: "loc-1", gm_config: "{}", },
              { status: 200, },
            );
          }

          case 2: {
            return Response.json({ name: "Eldoria", }, { status: 200, },);
          }

          case 3: {
            return Response.json({ data: [], }, { status: 200, },);
          }

          case 4: {
            return Response.json({ data: [], }, { status: 200, },);
          }

          case 5: {
            return Response.json({ id: "loc-1", state: { time_of_day: null, }, }, { status: 200, },);
          }

          default: {
            return Response.json([], { status: 200, },);
          }
        }
      };

      await s.refresh();
      expect(s.isStoryMode,).toBe(true,);
      expect(s.worldName,).toBe("Eldoria",);
      expect(s.loading,).toBe(false,);
    });

    test("a snapshot-driven refresh keeps one subscription (no reconnect storm)", async () => {
      const s = makeState();
      (s as { _activeChatId(): string | null })._activeChatId = () => "chat-1";
      fetchHandler = (url,) => {
        if (url.endsWith("/participants",)) { return Response.json([], { status: 200, },); }

        if (url.includes("/story-turns",) || url.includes("/quests",)) {
          return Response.json({ data: [], }, { status: 200, },);
        }

        if (url.includes("/chats/",)) {
          return Response.json({ mode: "story", world_id: "world-1", gm_config: "{}", }, { status: 200, },);
        }

        return Response.json({ data: [], name: "World", }, { status: 200, },);
      };

      (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;

      await s.refresh();
      expect(FakeEventSource.instances.length,).toBe(1,);

      // The server replays its snapshot on every subscribe and the panel
      // refreshes on it — re-subscribing per refresh would loop forever.
      FakeEventSource.instances[0]?.emit("story-state",);
      await new Promise((resolve,) => setTimeout(resolve, 0,));
      expect(FakeEventSource.instances.length,).toBe(1,);
    });
  },);
},);

describeOrSkip("storyState.init", () => {
  test("init delegates to refresh", async () => {
    const s = makeState();
    (s as { _activeChatId(): string | null })._activeChatId = () => null;
    let calls = 0;
    s.refresh = mock(async () => {
      calls++;
    },) as unknown as StoryStateComponent["refresh"];

    await s.init();
    expect(calls,).toBe(1,);
  });
},);

describeOrSkip("storyState.refresh error path", () => {
  test("stores the error and clears loading when _loadChat throws", async () => {
    const s = makeState();
    (s as { _activeChatId(): string | null })._activeChatId = () => "chat-1";
    s._loadChat = mock(async () => {
      throw new Error("boom",);
    },) as unknown as StoryStateComponent["_loadChat"];

    await s.refresh();
    expect(s.error,).toBe("boom",);
    expect(s.loading,).toBe(false,);
  });
},);

describeOrSkip("storyState.refresh sequence guard", () => {
  // Regression: a slow refresh for chat A used to keep writing shared state
  // (world ids, quests, worldState, stream subscription) after the user had
  // switched to chat B — cross-chat bleed and a wrong-world SSE subscription.
  test("a slow stale refresh does not overwrite newer state", async () => {
    const s = makeState();
    (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;

    let activeChat = "chat-A";
    (s as { _activeChatId(): string | null })._activeChatId = () => activeChat;

    const { promise: gate, resolve: open, } = Promise.withResolvers<void>();
    let chatACalls = 0;
    fetchHandler = (url,) => {
      if (url.endsWith("/chats/chat-A",)) {
        chatACalls += 1;
        // First read (chat A) hangs until the newer refresh has finished.
        if (chatACalls === 1) {
          return gate.then(() =>
            Response.json({
              mode: "story",
              world_id: "world-A",
              current_location_id: "loc-A",
            },)
          );
        }

        return Promise.resolve(Response.json({
          mode: "story",
          world_id: "world-A",
          current_location_id: "loc-A",
        },),);
      }

      if (url.endsWith("/chats/chat-B",)) {
        return Promise.resolve(Response.json({
          mode: "story",
          world_id: "world-B",
          current_location_id: "loc-B",
        },),);
      }

      return Promise.resolve(Response.json("{}", { status: 200, },),);
    };

    const stale = s.refresh();
    activeChat = "chat-B";
    await s.refresh();
    open();
    await stale;

    expect(s.chatId,).toBe("chat-B",);
    expect(s._worldId,).toBe("world-B",);
    expect(s._locationId,).toBe("loc-B",);
    expect(s.loading,).toBe(false,);
  });
},);

describeOrSkip("storyState controls (step/escalate/narration)", () => {
  test("stepTurn posts the step action", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    mockFetch(200, { ok: true, },);
    await s.stepTurn();
    expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/story/step",);
    expect(fetchCalls[0]?.opts.method,).toBe("POST",);
  });

  test("stepTurn notifies with the server message on failure", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    mockFetch(404, { message: "step unavailable", },);
    await s.stepTurn();
    expect(toasts[0],).toBe("step unavailable",);
  });

  test("stepTurn no-ops without a chat id", async () => {
    const s = makeState();
    s.chatId = null;
    await s.stepTurn();
    expect(fetchCalls,).toEqual([],);
  });

  test("escalateToMe posts to the gm escalate endpoint", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    mockFetch(200, { ok: true, },);
    await s.escalateToMe();
    expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/gm/escalate",);
  });

  test("escalateToMe notifies on failure", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    mockFetch(500, {},);
    await s.escalateToMe();
    expect(toasts[0],).toContain("escalate",);
  });

  test("escalateToMe no-ops without a chat id", async () => {
    const s = makeState();
    s.chatId = null;
    await s.escalateToMe();
    expect(fetchCalls,).toEqual([],);
  });

  test("injectNarration posts the narration action", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    mockFetch(200, { ok: true, },);
    await s.injectNarration();
    expect(fetchCalls[0]?.url,).toBe("/api/v1/chats/chat-1/story/narration",);
  });

  test("injectNarration notifies on failure", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    mockFetch(500, {},);
    await s.injectNarration();
    expect(toasts[0],).toContain("narration",);
  });

  test("injectNarration no-ops without a chat id", async () => {
    const s = makeState();
    s.chatId = null;
    await s.injectNarration();
    expect(fetchCalls,).toEqual([],);
  });

  test("togglePause no-ops without a chat id", async () => {
    const s = makeState();
    s.chatId = null;
    await s.togglePause();
    expect(fetchCalls,).toEqual([],);
  });
},);

describeOrSkip("storyState quest error paths", () => {
  test("createQuest notifies an error on non-ok without reloading", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    (s as unknown as { _worldId: string | null })._worldId = "world-1";
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    mockFetch(422, {},);
    await s.createQuest("Side quest",);
    expect(toasts[0],).toBe("Quest creation failed",);
    expect(fetchCalls,).toHaveLength(1,);
  });

  test("createQuest notifies an error on network failure", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    (s as unknown as { _worldId: string | null })._worldId = "world-1";
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    fetchHandler = () => {
      throw new Error("offline",);
    };

    await s.createQuest("Side quest",);
    expect(toasts[0],).toBe("Quest creation failed",);
  });

  test("acceptQuest notifies an error on non-ok and network failure", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    mockFetch(409, {},);
    await s.acceptQuest("q1",);
    expect(toasts.at(-1,),).toBe("Quest acceptance failed",);

    fetchHandler = () => {
      throw new Error("offline",);
    };

    await s.acceptQuest("q1",);
    expect(toasts.at(-1,),).toBe("Quest acceptance failed",);
  });

  test("deleteQuest notifies an error on non-ok and keeps the quest", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    s.quests = [{ id: "q1", name: "A", type: "composite", status: "active", progress: 10, },];
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    mockFetch(404, {},);
    await s.deleteQuest("q1",);
    expect(toasts[0],).toBe("Quest deletion failed",);
    expect(s.quests,).toHaveLength(1,);
  });

  test("deleteQuest notifies an error on network failure", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    s.quests = [{ id: "q1", name: "A", type: "composite", status: "active", progress: 10, },];
    const toasts: string[] = [];
    s.notify = (message: string,) => {
      toasts.push(message,);
    };

    fetchHandler = () => {
      throw new Error("offline",);
    };

    await s.deleteQuest("q1",);
    expect(toasts[0],).toBe("Quest deletion failed",);
    expect(s.quests,).toHaveLength(1,);
  });

  test("deleteQuest keeps other quests when the id is unknown", async () => {
    const s = makeState();
    s.chatId = "chat-1";
    s.quests = [{ id: "q1", name: "A", type: "composite", status: "active", progress: 10, },];
    mockFetch(200, { ok: true, },);
    await s.deleteQuest("q-other",);
    expect(s.quests,).toHaveLength(1,);
  });
},);

describeOrSkip("storyState configure (D4)", () => {
  test("seedStoryConfig reads strategy/maxTurns and merges thresholds over defaults", () => {
    const seeded = seedStoryConfig({
      turn_strategy: "scene_based",
      max_turns: 12,
      gm_config: JSON.stringify({ qualityThresholds: { accept: 85, bogus: 1, }, },),
    },);

    expect(seeded.turnStrategy,).toBe("scene_based",);
    expect(seeded.maxTurns,).toBe(12,);
    expect(seeded.qualityThresholds,).toEqual({
      accept: 85,
      regenerate: 40,
      escalate: 40,
      maxRegenerations: 3,
    },);
  });

  test("seedStoryConfig falls back for unknown strategy and missing values", () => {
    const seeded = seedStoryConfig({ turn_strategy: "nonsense", max_turns: null, gm_config: null, },);

    expect(seeded.turnStrategy,).toBe("round_robin",);
    expect(seeded.maxTurns,).toBeNull();
    expect(seeded.qualityThresholds.accept,).toBe(70,);
  });

  test("buildStoryConfigPayload sends only the four known threshold keys", () => {
    const payload = buildStoryConfigPayload({
      turnStrategy: "hybrid",
      maxTurns: 5,
      qualityThresholds: {
        accept: 1,
        regenerate: 2,
        escalate: 3,
        maxRegenerations: 4,
        coherence: 99,
      } as never,
    },);

    expect(payload,).toEqual({
      turnStrategy: "hybrid",
      maxTurns: 5,
      qualityThresholds: { accept: 1, regenerate: 2, escalate: 3, maxRegenerations: 4, },
    },);
  });

  test("_loadChat seeds storyConfig from the chat detail", async () => {
    const s = makeState();
    s.chatId = "chat-9";
    mockFetch(200, {
      mode: "story",
      world_id: null,
      current_location_id: null,
      turn_strategy: "initiative",
      max_turns: 7,
      gm_config: JSON.stringify({ qualityThresholds: { escalate: 55, }, },),
    },);

    await s._loadChat();

    expect(s.storyConfig.turnStrategy,).toBe("initiative",);
    expect(s.storyConfig.maxTurns,).toBe(7,);
    expect(s.storyConfig.qualityThresholds.escalate,).toBe(55,);
    expect(s.storyConfig.qualityThresholds.accept,).toBe(70,);
  });

  test("saveStoryConfig POSTs the FULL draft and sets the saved status key", async () => {
    const s = makeState();
    s.chatId = "chat-9";
    s.storyConfig = {
      turnStrategy: "quest_driven",
      maxTurns: 20,
      qualityThresholds: { accept: 80, regenerate: 30, escalate: 25, maxRegenerations: 2, },
    };

    mockFetch(200, { ok: true, },);

    await s.saveStoryConfig();

    expect(s.storyConfigStatusKey,).toBe("story.configSaved",);
    expect(s.storyConfigSaving,).toBe(false,);
    expect(fetchCalls,).toHaveLength(1,);
    const call = fetchCalls[0]!;
    expect(call.url,).toBe("/api/v1/chats/chat-9/story/configure",);
    expect(call.opts.method,).toBe("POST",);
    expect(JSON.parse(String(call.opts.body,),),).toEqual({
      turnStrategy: "quest_driven",
      maxTurns: 20,
      qualityThresholds: { accept: 80, regenerate: 30, escalate: 25, maxRegenerations: 2, },
    },);
  });

  test("saveStoryConfig surfaces failure via the status key and unblocks saving", async () => {
    const s = makeState();
    s.chatId = "chat-9";
    fetchHandler = () => {
      throw new Error("offline",);
    };

    await s.saveStoryConfig();

    expect(s.storyConfigStatusKey,).toBe("story.configSaveFailed",);
    expect(s.storyConfigSaving,).toBe(false,);
  });

  test("saveStoryConfig is a no-op without a chat id", async () => {
    const s = makeState();
    s.chatId = null;
    mockFetch(200, { ok: true, },);

    await s.saveStoryConfig();

    expect(fetchCalls,).toHaveLength(0,);
    expect(s.storyConfigStatusKey,).toBeNull();
  });
},);
