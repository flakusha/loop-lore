// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Quests page tests — pagination math, progress clamping, expand/edit
 * behavior, and the fetch-backed load/init flows.
 *
 * Resource contract: each test gets a fresh page state object; fetch and
 * location are stubbed per-test in beforeEach and restored in afterEach.
 * No shared DOM, timers, or network. Order-independent.
 */
import "../alpine/i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test as bunTest, } from "bun:test";
import { describeOrSkip, } from "../../test-utils/isolate-only";
import type { QuestRow, } from "./quests-parts";

// Serial: tests swap globalThis fetch/location/document per test — --concurrent interleaving breaks them.
const test = bunTest.serial;

// ── minimal fake DOM (querySelector registry + createElement) ──

type FakeEl = {
  tagName: string;
  className: string;
  textContent: string;
  children: FakeEl[];
  removedClasses: string[];
  classList: { add: (c: string,) => void; remove: (c: string,) => void; contains: (c: string,) => boolean };
  append: (...kids: FakeEl[]) => void;
  setAttribute: (name: string, value: string,) => void;
  addEventListener: (type: string, fn: () => void,) => void;
  remove: () => void;
};

function makeEl(tag: string,): FakeEl {
  const el: FakeEl = {
    tagName: tag,
    className: "",
    textContent: "",
    children: [],
    removedClasses: [],
    classList: {
      add: (c,) => {
        el.className += ` ${c}`;
      },
      remove: (c,) => {
        el.removedClasses.push(c,);
      },
      contains: () => false,
    },
    append: (...kids) => {
      el.children.push(...kids,);
    },
    setAttribute: () => {},
    addEventListener: () => {},
    remove: () => {},
  };

  return el;
}

function installFakeDocument(): { selectors: Map<string, FakeEl>; toasts: () => { type: string; message: string }[] } {
  const selectors = new Map<string, FakeEl>();
  const container = makeEl("div",);
  selectors.set("#toast-container", container,);
  (globalThis as { document: unknown }).document = {
    cookie: "",
    querySelector: (sel: string,) => selectors.get(sel,) ?? null,
    createElement: (tag: string,) => makeEl(tag,),
  };

  return {
    selectors,
    toasts: () =>
      container.children.map((t,) => ({
        type: (t.className.match(/toast\s+(\S+)/,) ?? [])[1] ?? "",
        message: t.children[1]?.textContent ?? "",
      })),
  };
}

// ── fetch / location stubs ───────────────────────────────────

type FetchOpts = Record<string, unknown>;
let fetchCalls: { url: string; opts?: FetchOpts }[] = [];
let fetchImpl: (url: string, opts?: FetchOpts,) => Promise<Response> = async () =>
  new Response(JSON.stringify({ data: [], total: 0, },), {
    status: 200,
    headers: { "Content-Type": "application/json", },
  },);

const realFetch = globalThis.fetch;
const realLocation = (globalThis as { location?: unknown }).location;
let assignedUrls: string[] = [];

function jsonResponse(body: unknown, status = 200,): Response {
  return new Response(JSON.stringify(body,), {
    status,
    headers: { "Content-Type": "application/json", },
  },);
}

function questRow(overrides: Partial<QuestRow> = {},): QuestRow {
  return {
    id: "q1",
    name: "Find the Relic",
    description: "old text",
    type: "collection",
    category: "side",
    status: "active",
    priority: 5,
    progress: 2,
    target: 5,
    world_id: "w1",
    created_at: "2026-01-02T03:04:05.000Z",
    giver_actor_id: null,
    assignee_actor_id: null,
    deadline: null,
    rewards: "{}",
    narrative_hooks: "[]",
    ...overrides,
  };
}

function page() {
  const fn = (globalThis as unknown as Record<string, () => Record<string, unknown>>).questsPage;
  if (typeof fn !== "function") { throw new Error("questsPage not registered",); }
  return fn() as {
    worldId: string;
    worldName: string;
    quests: QuestRow[];
    total: number;
    page: number;
    pageSize: number;
    loading: boolean;
    expandedQuest: string;
    editName: string;
    editDescription: string;
    editPriority: number;

    editTarget: number;
    editGiverActorId: string;
    editAssigneeActorId: string;
    editDeadline: string;
    editRewardXp: number;
    editRewardItems: string;
    editObjectives: string;
    worldOptions: { id: string; name: string }[];
    readonly totalPages: number;
    init(): Promise<void>;
    loadWorlds(): Promise<void>;
    loadQuests(): Promise<void>;
    goToWorld(id: string,): void;
    goPage(p: number,): Promise<void>;
    formatDate(iso: string | null,): string;
    progressPct(q: QuestRow,): number;
    expandQuest(questId: string,): void;
    showCreateForm: boolean;
    createName: string;
    createDescription: string;
    createType: string;
    createCategory: string;
    createPriority: number;
    createTarget: number;
    createGiverActorId: string;
    createAssigneeActorId: string;
    createDeadline: string;
    createRewardXp: number;
    createRewardItems: string;
    createObjectives: string;
    createRewards: string;
    createNarrativeHooks: string;
    createConfig: string;
    editRewards: string;
    confirmDeleteQuest: string;
    advanceDelta: number;
    createQuest(): Promise<void>;
    deleteQuest(questId: string,): Promise<void>;
    saveQuest(questId: string,): Promise<void>;
    acceptQuest(questId: string, assigneeActorId?: string,): Promise<void>;
    advanceQuest(questId: string,): Promise<void>;
    questRewards(q: QuestRow,): string[];
    questObjectives(q: QuestRow,): { progress: number; narrative: string }[];
    questMilestones(q: QuestRow,): { progress: number; narrative: string }[];
    questRewardChips(q: QuestRow,): string[];
  };
}

beforeEach(() => {
  const fake = installFakeDocument();
  fakeDoc = fake;
  fetchCalls = [];
  assignedUrls = [];
  fetchImpl = async () => jsonResponse({ data: [], total: 0, },);
  (globalThis as { fetch: unknown }).fetch = (url: string, opts?: FetchOpts,) => {
    fetchCalls.push({ url, opts, },);
    return fetchImpl(url, opts,);
  };

  (globalThis as { location: unknown }).location = {
    search: "",
    assign: (url: string,) => {
      assignedUrls.push(url,);
    },
  };
},);

let fakeDoc: ReturnType<typeof installFakeDocument>;

afterEach(() => {
  (globalThis as { fetch: unknown }).fetch = realFetch;
  (globalThis as { location?: unknown }).location = realLocation;
},);

// Register the page component (idempotent module-level globalThis write).
let modPromise: Promise<unknown> | null = null;
function loadModule(): Promise<unknown> {
  modPromise ??= import("./quests");
  return modPromise;
}

// ── pure derived state ───────────────────────────────────────

describe("questsPage — derived state", () => {
  test("totalPages is at least 1 and ceil(total/pageSize)", async () => {
    await loadModule();
    const p = page();
    expect(p.totalPages,).toBe(1,); // 0 total → 1

    p.total = 45;
    p.pageSize = 20;
    expect(p.totalPages,).toBe(3,);

    p.total = 40;
    expect(p.totalPages,).toBe(2,); // exact multiple, no extra page
  });

  test("progressPct clamps to [0, 100] and treats a non-positive target as 0", async () => {
    await loadModule();
    const p = page();
    expect(p.progressPct(questRow({ progress: 0, target: 0, },),),).toBe(0,);
    expect(p.progressPct(questRow({ progress: 0, target: -3, },),),).toBe(0,);
    expect(p.progressPct(questRow({ progress: 50, target: 200, },),),).toBe(25,);
    expect(p.progressPct(questRow({ progress: 300, target: 200, },),),).toBe(100,);
  });

  test("formatDate renders '-' for null timestamps", async () => {
    await loadModule();
    const p = page();
    expect(p.formatDate(null,),).toBe("-",);
    expect(p.formatDate("2026-01-02T03:04:05.000Z",),).not.toBe("-",);
  });
});

// ── expand/edit selection state ──────────────────────────────

describe("questsPage — expandQuest", () => {
  test("selecting a quest populates edit fields; selecting it again collapses", async () => {
    await loadModule();
    const p = page();
    p.quests = [
      questRow({ id: "q1", name: "Relic", description: "old", priority: 7, },),
      questRow({ id: "q2", name: "Other", description: null, priority: 1, },),
    ];

    p.expandQuest("q1",);
    expect(p.expandedQuest,).toBe("q1",);
    expect(p.editName,).toBe("Relic",);
    expect(p.editDescription,).toBe("old",);
    expect(p.editPriority,).toBe(7,);

    p.expandQuest("q2",);
    expect(p.expandedQuest,).toBe("q2",);
    expect(p.editName,).toBe("Other",);
    expect(p.editDescription,).toBe("",); // null description becomes empty string

    p.expandQuest("q2",);
    expect(p.expandedQuest,).toBe("",); // toggle collapse
  });
});

// ── fetch-backed flows ───────────────────────────────────────

// ISOLATED-only (loading + write actions): async tests swap fetch/toast per
// test; a shared-process --concurrent run interleaves another file at await
// points and swaps the same globals mid-test (passes alone and serially).
describeOrSkip("questsPage — loading", () => {
  test("loadQuests populates quests, total, and world name, then clears loading", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    fetchImpl = async (url,) => {
      if (url.includes("/quests",)) { return jsonResponse({ data: [questRow(),], total: 41, },); }
      return jsonResponse({ name: "Castle World", },);
    };

    await p.loadQuests();

    expect(p.quests,).toHaveLength(1,);
    expect(p.total,).toBe(41,);
    expect(p.worldName,).toBe("Castle World",);
    expect(p.loading,).toBe(false,);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/quests?page=1&pageSize=20",);
  });

  test("loadQuests swallows network errors and resets loading", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    fetchImpl = async () => {
      throw new Error("down",);
    };

    await expect(p.loadQuests(),).resolves.toBeUndefined();
    expect(p.loading,).toBe(false,);
    expect(fakeDoc.toasts().some((t,) => t.type === "error" && t.message === "Failed to load quests"),).toBe(true,);
  });

  test("init with a valid worldId loads quests; with an unknown worldId redirects", async () => {
    await loadModule();
    const p = page();
    (globalThis as { location: { search: string } }).location.search = "?worldId=w1";
    fetchImpl = async (url,) =>
      url.includes("/quests",)
        ? jsonResponse({ data: [questRow(),], total: 1, },)
        : jsonResponse({ name: "Castle World", },);

    await p.init();
    expect(p.quests,).toHaveLength(1,);
    expect(assignedUrls,).toEqual([],);

    fetchImpl = async () => jsonResponse({ message: "nope", }, 404,);
    await p.init();
    expect(assignedUrls,).toEqual(["/views/quests",],);
  });

  test("init without worldId loads the world picker instead", async () => {
    await loadModule();
    const p = page();
    fetchImpl = async () => jsonResponse({ data: [{ id: "w1", name: "Castle World", },], },);

    await p.init();
    expect(p.worldOptions,).toEqual([{ id: "w1", name: "Castle World", },],);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds?pageSize=100",);
  });

  test("goPage updates the page and refetches with the new page number", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    fetchImpl = async () => jsonResponse({ data: [], total: 0, },);

    await p.goPage(3,);
    expect(p.page,).toBe(3,);
    const questFetches = fetchCalls.filter((c,) => c.url.includes("/quests",));
    expect(questFetches.at(-1,)?.url,).toBe("/api/v1/worlds/w1/quests?page=3&pageSize=20",);
  });
},);

// ── write actions ──────────────────────────────────────────

describeOrSkip("questsPage — write actions", () => {
  test("createQuest posts a trimmed body, toasts, resets the form and reloads", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    p.createName = "  Find the Relic  ";
    p.createDescription = "  look nearby  ";
    p.createType = "collection";
    p.createCategory = "side";
    p.createPriority = 0;
    p.showCreateForm = true;
    fetchImpl = async (_url, opts,) =>
      opts?.method === "POST"
        ? jsonResponse({ id: "q1", },)
        : jsonResponse({ data: [questRow(),], total: 1, },);

    await p.createQuest();

    const post = fetchCalls.find((c,) => c.opts?.method === "POST")!;
    expect(post.url,).toBe("/api/v1/worlds/w1/quests",);
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({
      name: "Find the Relic",
      description: "look nearby",
      type: "collection",
      category: "side",
      priority: 0,
      target: 10,

      giverActorId: null,
      assigneeActorId: null,
      deadline: null,
      rewards: null,
      narrativeHooks: [],
    },);

    expect(p.showCreateForm,).toBe(false,);
    expect(p.createName,).toBe("",);
    expect(p.quests,).toHaveLength(1,);
    expect(fakeDoc.toasts(),).toEqual([{ type: "success", message: "Quest created", },],);
  });

  test("createQuest ignores a blank name and surfaces server/network errors", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    p.createName = "   ";
    await p.createQuest();
    expect(fetchCalls,).toHaveLength(0,);

    p.createName = "Relic";
    fetchImpl = async () => jsonResponse({}, 400,);
    await p.createQuest();
    expect(fakeDoc.toasts(),).toEqual([{ type: "error", message: "Network error", },],);

    fetchImpl = async () => {
      throw new Error("offline",);
    };

    await p.createQuest();
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Network error", },);
  });

  test("createQuest submits giver/assignee/deadline/rewards/narrativeHooks/target/config", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    p.createName = "Contract";
    p.createType = "rescue";
    p.createCategory = "bounty";
    p.createPriority = 3;
    p.createTarget = 4;
    p.createDeadline = "2027-03-01T12:00:00.000Z";
    p.createGiverActorId = "giver-1";
    p.createAssigneeActorId = "player-1";
    p.createRewards = '{"xp": 50, "items": [{"itemId": "potion", "quantity": 2}]}';
    p.createNarrativeHooks = '[{"progress": 2, "narrative": "Halfway"}]';
    p.createConfig = '{"locationId": "loc-1"}';
    fetchImpl = async (_url, opts,) =>
      opts?.method === "POST" ? jsonResponse({ id: "q1", },) : jsonResponse({ data: [], total: 0, },);

    await p.createQuest();
    const post = fetchCalls.find((c,) => c.opts?.method === "POST")!;
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({
      name: "Contract",
      description: "",
      type: "rescue",
      category: "bounty",
      priority: 3,
      target: 4,
      deadline: "2027-03-01T12:00:00.000Z",
      giverActorId: "giver-1",
      assigneeActorId: "player-1",
      rewards: { xp: 50, items: [{ itemId: "potion", quantity: 2, },], },
      narrativeHooks: [{ progress: 2, narrative: "Halfway", },],
      config: { locationId: "loc-1", },
    },);
  });

  test("createQuest rejects malformed JSON fields without posting", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    p.createName = "Bad";
    p.createRewards = "{not json";
    await p.createQuest();
    expect(fetchCalls,).toHaveLength(0,);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Enter valid JSON.", },);

    p.createRewards = "";
    p.createNarrativeHooks = "{}";
    await p.createQuest();
    expect(fetchCalls,).toHaveLength(0,);
  });

  test("saveQuest sends deadline and parsed rewards from the edit form", async () => {
    await loadModule();
    const p = page();
    p.quests = [questRow({ deadline: "2027-01-01T00:00:00.000Z", rewards: '{"xp": 10}', },),];
    p.expandQuest("q1",);
    expect(p.editDeadline,).toBe("2027-01-01",);
    expect(p.editRewards,).toBe('{"xp": 10}',);
    p.editDeadline = "2027-05-01T00:00:00.000Z";
    p.editRewards = '{"xp": 25}';
    fetchImpl = async (_url, opts,) =>
      opts?.method === "PUT" ? jsonResponse({},) : jsonResponse({ data: [], total: 0, },);

    await p.saveQuest("q1",);
    const put = fetchCalls.find((c,) => c.opts?.method === "PUT")!;
    expect(JSON.parse(String(put.opts?.body,),),).toEqual({
      name: "Find the Relic",
      description: "old text",
      priority: 5,
      target: 5,
      giverActorId: null,
      assigneeActorId: null,
      deadline: "2027-05-01T00:00:00.000Z",
      rewards: { xp: 25, },
      narrativeHooks: [],
    },);
  });

  test("acceptQuest POSTs the accept endpoint, toasts and reloads", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    fetchImpl = async (_url, opts,) =>
      opts?.method === "POST" ? jsonResponse({ accepted: true, },) : jsonResponse({ data: [], total: 0, },);

    await p.acceptQuest("q1",);
    const post = fetchCalls.find((c,) => c.opts?.method === "POST")!;
    expect(post.url,).toBe("/api/v1/quests/q1/accept",);
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({},);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "success", message: "Quest accepted", },);
    expect(fetchCalls.some((c,) => c.url.includes("/worlds/w1/quests?page=",)),).toBe(true,);

    fetchImpl = async () => jsonResponse({}, 409,);
    await p.acceptQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Failed to accept quest", },);
  });

  test("quest card helpers render reward chips and milestones", async () => {
    await loadModule();
    const p = page();
    const q = questRow({
      rewards: '{"xp": 30, "items": [{"itemId": "gold", "quantity": 5}]}',
      narrative_hooks: '[{"progress": 2, "narrative": "Find the key"}]',
    },);

    expect(p.questRewardChips(q,),).toEqual(["+30 XP", "gold \u00d75",],);
    expect(p.questMilestones(q,),).toEqual([{ progress: 2, narrative: "Find the key", },],);
  });
  test("deleteQuest requires confirmation and reloads after a successful DELETE", async () => {
    await loadModule();
    const p = page();
    await p.deleteQuest("q1",);
    expect(fetchCalls,).toHaveLength(0,);

    p.confirmDeleteQuest = "q1";
    fetchImpl = async (_url, opts,) =>
      opts?.method === "DELETE" ? jsonResponse({},) : jsonResponse({ data: [], total: 0, },);

    await p.deleteQuest("q1",);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/quests/q1",);
    expect(fetchCalls[0]!.opts?.method,).toBe("DELETE",);
    expect(p.confirmDeleteQuest,).toBe("",);
    expect(fakeDoc.toasts(),).toEqual([{ type: "success", message: "Quest deleted", },],);

    p.confirmDeleteQuest = "q1";
    fetchImpl = async () => jsonResponse({}, 409,);
    await p.deleteQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Network error", },);
  });

  test("saveQuest PUTs trimmed edit fields, collapses and reloads on success", async () => {
    await loadModule();
    const p = page();
    p.quests = [questRow(),];
    p.expandQuest("q1",);
    p.editName = "  Renamed  ";
    p.editDescription = "   ";
    p.editPriority = 0;
    fetchImpl = async (_url, opts,) =>
      opts?.method === "PUT" ? jsonResponse({},) : jsonResponse({ data: [questRow(),], total: 1, },);

    await p.saveQuest("q1",);
    const put = fetchCalls.find((c,) => c.opts?.method === "PUT")!;
    expect(put.url,).toBe("/api/v1/quests/q1",);
    expect(JSON.parse(String(put.opts?.body,),),).toEqual({
      name: "Renamed",
      description: null,
      priority: 0,

      target: 5,
      giverActorId: null,
      assigneeActorId: null,
      deadline: null,
      rewards: null,
      narrativeHooks: [],
    },);

    expect(p.expandedQuest,).toBe("",);
    expect(fakeDoc.toasts(),).toEqual([{ type: "success", message: "Quest updated", },],);

    fetchImpl = async () => jsonResponse({}, 422,);
    await p.saveQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Network error", },);

    fetchImpl = async () => {
      throw new Error("offline",);
    };

    await p.saveQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Network error", },);
  });

  test("advanceQuest POSTs the delta and applies the returned progress", async () => {
    await loadModule();
    const p = page();
    p.quests = [questRow({ progress: 2, target: 5, },),];
    p.advanceDelta = 3;
    fetchImpl = async (_url, opts,) =>
      opts?.method === "POST" ? jsonResponse({ progress: 4, },) : jsonResponse({ data: [], total: 0, },);

    await p.advanceQuest("q1",);
    const post = fetchCalls.find((c,) => c.opts?.method === "POST")!;
    expect(post.url,).toBe("/api/v1/quests/q1/progress",);
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({ delta: 3, },);
    expect(p.quests[0]!.progress,).toBe(4,);
    expect(fakeDoc.toasts(),).toEqual([{ type: "success", message: "Progress advanced", },],);

    fetchImpl = async () => jsonResponse({}, 400,);
    await p.advanceQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Network error", },);

    fetchImpl = async () => {
      throw new Error("offline",);
    };

    await p.advanceQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Network error", },);
  });

  test("createQuest sends giver/assignee/deadline/target/rewards/objectives", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    p.createName = "Relic Hunt";
    p.createDescription = "Find it";
    p.createGiverActorId = " npc-1 ";
    p.createAssigneeActorId = "hero-1";
    p.createDeadline = "2027-02-01";
    p.createTarget = 4;
    p.createRewardXp = 50;
    p.createRewardItems = "gem: 2\ncoin: 5";
    p.createObjectives = "2: Find the cave\n4: Return home";
    fetchImpl = async (_url, opts,) =>
      opts?.method === "POST"
        ? jsonResponse({ id: "q1", },)
        : jsonResponse({ data: [], total: 0, },);

    await p.createQuest();

    const post = fetchCalls.find((c,) => c.opts?.method === "POST")!;
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({
      name: "Relic Hunt",
      description: "Find it",
      type: "collection",
      category: "side",
      priority: 5,
      target: 4,
      giverActorId: "npc-1",
      assigneeActorId: "hero-1",
      deadline: "2027-02-01",
      rewards: { xp: 50, items: [{ itemId: "gem", quantity: 2, }, { itemId: "coin", quantity: 5, },], },
      narrativeHooks: [{ progress: 2, narrative: "Find the cave", }, { progress: 4, narrative: "Return home", },],
    },);

    expect(p.createObjectives,).toBe("",);
    expect(p.createRewardItems,).toBe("",);
  });

  test("expandQuest seeds extended edit fields and saveQuest persists them", async () => {
    await loadModule();
    const p = page();
    p.quests = [questRow({
      giver_actor_id: "npc-1",
      assignee_actor_id: "hero-1",
      deadline: "2027-02-01T00:00:00.000Z",
      target: 8,
      rewards: JSON.stringify({ xp: 10, loreUnlocks: ["secret",], },),
      narrative_hooks: JSON.stringify([{ progress: 4, narrative: "Halfway", },],),
    },),];

    p.expandQuest("q1",);
    expect(p.editGiverActorId,).toBe("npc-1",);
    expect(p.editAssigneeActorId,).toBe("hero-1",);
    expect(p.editDeadline,).toBe("2027-02-01",);
    expect(p.editTarget,).toBe(8,);
    expect(p.editRewardXp,).toBe(10,);
    expect(p.editObjectives,).toBe("4: Halfway",);

    p.editRewardXp = 20;
    p.editRewardItems = "gem: 1";
    p.editObjectives = "3: Step one";
    p.editDeadline = "";
    fetchImpl = async (_url, opts,) =>
      opts?.method === "PUT" ? jsonResponse({},) : jsonResponse({ data: [], total: 0, },);

    await p.saveQuest("q1",);
    const put = fetchCalls.find((c,) => c.opts?.method === "PUT")!;
    expect(JSON.parse(String(put.opts?.body,),),).toEqual({
      name: "Find the Relic",
      description: "old text",
      priority: 5,
      target: 8,
      giverActorId: "npc-1",
      assigneeActorId: "hero-1",
      deadline: null,
      rewards: { xp: 20, loreUnlocks: ["secret",], items: [{ itemId: "gem", quantity: 1, },], },
      narrativeHooks: [{ progress: 3, narrative: "Step one", },],
    },);
  });

  test("questRewards and questObjectives render parsed card chips and milestones", async () => {
    await loadModule();
    const p = page();
    const q = questRow({
      rewards: JSON.stringify({ xp: 100, items: [{ itemId: "gem", quantity: 2, },], },),
      narrative_hooks: JSON.stringify([{ progress: 3, narrative: "Find it", },],),
    },);

    expect(p.questRewards(q,),).toEqual(["+100 XP", "gem \u00d72",],);
    expect(p.questObjectives(q,),).toEqual([{ progress: 3, narrative: "Find it", },],);
  });

  test("acceptQuest POSTs accept, toasts success, reloads and handles errors", async () => {
    await loadModule();
    const p = page();
    p.worldId = "w1";
    fetchImpl = async (_url, opts,) =>
      opts?.method === "POST" ? jsonResponse({ accepted: true, },) : jsonResponse({ data: [], total: 0, },);

    await p.acceptQuest("q1", "hero-1",);
    const post = fetchCalls.find((c,) => c.opts?.method === "POST")!;
    expect(post.url,).toBe("/api/v1/quests/q1/accept",);
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({ assigneeActorId: "hero-1", },);
    expect(fakeDoc.toasts(),).toEqual([{ type: "success", message: "Quest accepted", },],);

    fetchImpl = async () => jsonResponse({ message: "not offered", }, 409,);
    await p.acceptQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "not offered", },);

    fetchImpl = async () => {
      throw new Error("offline",);
    };

    await p.acceptQuest("q1",);
    expect(fakeDoc.toasts().at(-1,),).toEqual({ type: "error", message: "Failed to accept quest", },);
  });

  test("goToWorld sets the query string; loadWorlds swallows network errors", async () => {
    await loadModule();
    const p = page();
    p.goToWorld("",);
    expect(fetchCalls,).toHaveLength(0,);
    p.goToWorld("w2",);
    expect((globalThis as { location: { search: string } }).location.search,).toBe("?worldId=w2",);

    fetchImpl = async () => {
      throw new Error("offline",);
    };

    await expect(p.loadWorlds(),).resolves.toBeUndefined();
    expect(p.worldOptions,).toEqual([],);
  });
},);
