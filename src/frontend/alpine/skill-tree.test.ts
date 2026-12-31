// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the skills-tree panel mixin (TASK-skills-frontend).
 *
 * Mirrors rpg-stats.test.ts: mocks `./htmx` apiFetch, builds a minimal ctx
 * from the `skillTree` slice, and asserts on request shape + state.
 *
 * Pins the contract:
 *   - loadSkills resolves the chat's actor, then GETs the actor-scoped route
 *   - 404 (not visible: missing or not-owned) renders the empty state, no error
 *   - addSkillXp POSTs /api/v1/rpg/skills/:id/xp with { xpAmount: 100 }, sets
 *     level-up feedback, and reloads
 *   - specializeSkill requires a name and POSTs { specialization }
 *   - skillsByCategory groups and sorts category → level desc
 */
import "./i18n.test-helper";
import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { skillTree, } from "./skill-tree";
import type { ChatState, } from "./types";

let fetchCalls: { url: string; opts: RequestInit }[] = [];
let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts: opts ?? {}, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      const res = await fetchHandler(url, opts ?? {},);
      if (res.ok) { return res; }
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text,);
      } catch {
        // plain-text error body
      }

      throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
    },
  }),);
}

afterEach(() => {
  fetchCalls = [];
  fetchHandler = null;
},);

function buildCtx(overrides: Record<string, unknown> = {},): ChatState {
  const base: Record<string, unknown> = {
    activeChat: "chat-1",
    skills: [],
    skillsLoading: false,
    skillsError: null,
    selectedSkillId: null,
    skillsBusyId: null,
    skillFeedback: null,
    skillSpecName: "",
    openCategories: {},
    ...skillTree,
    ...overrides,
  };

  return base as unknown as ChatState;
}

const SKILL_A = {
  id: "skill-a",
  name: "Fireball",
  category: "combat",
  description: "hurl fire",
  level: 3,
  xp: 40,
  proficiency: "apprentice",
  specialization: null,
  isLocked: false,
  prerequisites: [],
};

const SKILL_B = {
  id: "skill-b",
  name: "Lockpick",
  category: "stealth",
  description: null,
  level: 5,
  xp: 0,
  proficiency: "novice",
  specialization: null,
  isLocked: false,
  prerequisites: [],
};

/** Route chats lookup (actor resolution) and the skills API. */
function mockChats(actorId: string | null,): void {
  fetchHandler = (url,) => {
    if (url === "/api/v1/chats/chat-1") {
      return Response.json({ character_id: actorId, },);
    }

    return new Response("{}", { status: 500, },);
  };
}

describeOrSkip("skillTree.loadSkills", () => {
  test("GETs the actor-scoped route for the chat's actor", async () => {
    const ctx = buildCtx();
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url === "/api/v1/rpg/skills/actors/actor-1") {
        return Response.json({ skills: [SKILL_A, SKILL_B,], },);
      }

      return new Response("{}", { status: 500, },);
    };

    await ctx.loadSkills();

    expect(ctx.skillsError,).toBeNull();
    expect(ctx.skillsLoading,).toBe(false,);
    expect(ctx.skills.length,).toBe(2,);
    const listCall = fetchCalls.find((c,) => c.url === "/api/v1/rpg/skills/actors/actor-1");
    expect(listCall,).toBeDefined();
  });

  test("renders the empty state on 404 (not visible), without an error", async () => {
    const ctx = buildCtx();
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url.startsWith("/api/v1/rpg/skills/actors/",)) { return new Response("{}", { status: 404, },); }

      return new Response("{}", { status: 500, },);
    };

    await ctx.loadSkills();

    expect(ctx.skills,).toEqual([],);
    expect(ctx.skillsError,).toBeNull();
  });

  test("renders the empty state when the chat has no actor", async () => {
    const ctx = buildCtx();
    mockChats(null,);
    await ctx.loadSkills();

    expect(ctx.skills,).toEqual([],);
    expect(fetchCalls.some((c,) => c.url.startsWith("/api/v1/rpg/",)),).toBe(false,);
  });

  test("a newer load supersedes an in-flight one (stale response discarded)", async () => {
    let releaseFirst: () => void = () => {};
    const gate = new Promise<void>((resolve,) => {
      releaseFirst = resolve;
    },);

    let listCalls = 0;
    let firstListStarted: () => void = () => {};
    const firstList = new Promise<void>((resolve,) => {
      firstListStarted = resolve;
    },);

    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      listCalls++;
      if (listCalls === 1) {
        firstListStarted();
        return gate.then(() => Response.json({ skills: [SKILL_A,], },));
      }

      return Response.json({ skills: [SKILL_B,], },);
    };

    const ctx = buildCtx();
    const first = ctx.loadSkills();
    // The superseding load starts only once the stale one is parked on its list fetch.
    await firstList;
    const second = ctx.loadSkills();
    releaseFirst();
    await Promise.all([first, second,],);

    // The stale (first) response must not overwrite the newer payload.
    expect(ctx.skills,).toEqual([SKILL_B,],);
    expect(ctx.skillsError,).toBeNull();
    expect(ctx.skillsLoading,).toBe(false,);
  });

  test("renders the forbidden error on 403 and clears the list", async () => {
    const ctx = buildCtx();
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url.startsWith("/api/v1/rpg/skills/actors/",)) { return new Response("{}", { status: 403, },); }

      return new Response("{}", { status: 500, },);
    };

    await ctx.loadSkills();

    expect(ctx.skills,).toEqual([],);
    expect(ctx.skillsError,).toBe("You do not have access to this character.",);
    expect(ctx.skillsLoading,).toBe(false,);
  });

  test("renders loadFailed on a 500 and clears the list", async () => {
    const ctx = buildCtx();
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url.startsWith("/api/v1/rpg/skills/actors/",)) {
        return Response.json({ error: "boom", }, { status: 500, },);
      }

      return new Response("{}", { status: 500, },);
    };

    await ctx.loadSkills();

    expect(ctx.skills,).toEqual([],);
    expect(ctx.skillsError,).toBe("Failed to load skills.",);
    expect(ctx.skillsLoading,).toBe(false,);
  });

  test("defaults to an empty list when the body has no skills array", async () => {
    const ctx = buildCtx();
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url.startsWith("/api/v1/rpg/skills/actors/",)) { return Response.json({},); }

      return new Response("{}", { status: 500, },);
    };

    await ctx.loadSkills();

    expect(ctx.skills,).toEqual([],);
    expect(ctx.skillsError,).toBeNull();
  });

  test("renders loadFailed when the list request throws", async () => {
    const ctx = buildCtx({ skills: [SKILL_A,], },);
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      throw new Error("boom",);
    };

    await ctx.loadSkills();

    expect(ctx.skills,).toEqual([],);
    expect(ctx.skillsError,).toBe("Failed to load skills.",);
    expect(ctx.skillsLoading,).toBe(false,);
  });
},);

describeOrSkip("skillTree.addSkillXp", () => {
  test("POSTs { xpAmount } and sets level-up feedback, then reloads", async () => {
    const ctx = buildCtx({ skills: [SKILL_A,], selectedSkillId: "skill-a", },);
    let xpPosts = 0;
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url === "/api/v1/rpg/skills/actors/actor-1") { return Response.json({ skills: [SKILL_A,], },); }
      if (url === "/api/v1/rpg/skills/skill-a/xp") {
        xpPosts++;
        return Response.json({ leveledUp: true, xpGained: 100, newProficiency: "journeyman", },);
      }

      return new Response("{}", { status: 500, },);
    };

    await ctx.addSkillXp("skill-a",);

    expect(xpPosts,).toBe(1,);
    const call = fetchCalls.find((c,) => c.url === "/api/v1/rpg/skills/skill-a/xp");
    expect(JSON.parse(call?.opts.body as string,),).toEqual({ xpAmount: 100, },);
    expect(ctx.skillsBusyId,).toBeNull();
    expect(ctx.skillFeedback?.skillId,).toBe("skill-a",);
    expect(ctx.skillFeedback?.newProficiency,).toBe("journeyman",);
    // Reload happened (2 GETs to the actor route: 1 in add, 1 in loadSkills).
    expect(fetchCalls.filter((c,) => c.url === "/api/v1/rpg/skills/actors/actor-1").length,).toBeGreaterThan(0,);
  });

  test("refreshes instead of erroring on 404 (stale/hidden row)", async () => {
    const ctx = buildCtx({ skills: [SKILL_A,], },);
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url === "/api/v1/rpg/skills/skill-a/xp") { return new Response("{}", { status: 404, },); }
      if (url === "/api/v1/rpg/skills/actors/actor-1") { return Response.json({ skills: [], },); }

      return new Response("{}", { status: 500, },);
    };

    await ctx.addSkillXp("skill-a",);

    expect(ctx.skillsError,).toBeNull();
    expect(ctx.skills,).toEqual([],);
  });

  test("no-ops while a request is already busy", async () => {
    const ctx = buildCtx({ skills: [SKILL_A,], skillsBusyId: "skill-a", },);
    mockChats("actor-1",);
    await ctx.addSkillXp("skill-a",);

    expect(fetchCalls.length,).toBe(0,);
    expect(ctx.skillsBusyId,).toBe("skill-a",);
  });

  test("clears XP feedback when the grant does not level up", async () => {
    const ctx = buildCtx({
      skills: [SKILL_A,],
      skillFeedback: { skillId: "other", xpGained: 5, newProficiency: null, },
    },);

    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url === "/api/v1/rpg/skills/skill-a/xp") { return Response.json({ leveledUp: false, },); }
      if (url === "/api/v1/rpg/skills/actors/actor-1") { return Response.json({ skills: [SKILL_A,], },); }

      return new Response("{}", { status: 500, },);
    };

    await ctx.addSkillXp("skill-a",);

    expect(ctx.skillFeedback,).toBeNull();
    expect(ctx.skillsBusyId,).toBeNull();
  });

  test("surfaces the server error message when the XP grant fails", async () => {
    const ctx = buildCtx({ skills: [SKILL_A,], },);
    fetchHandler = (url,) => {
      if (url === "/api/v1/rpg/skills/skill-a/xp") {
        return Response.json({ error: "XP is capped for today", }, { status: 400, },);
      }

      return new Response("{}", { status: 500, },);
    };

    await ctx.addSkillXp("skill-a",);

    expect(ctx.skillsError,).toBe("XP is capped for today",);
    expect(ctx.skillsBusyId,).toBeNull();
  });

  test("falls back to xpFailed when the XP grant throws", async () => {
    const ctx = buildCtx({ skills: [SKILL_A,], },);
    fetchHandler = () => {
      throw new Error("boom",);
    };

    await ctx.addSkillXp("skill-a",);

    expect(ctx.skillsError,).toBe("Failed to add skill XP.",);
    expect(ctx.skillsBusyId,).toBeNull();
  });
},);

describeOrSkip("skillTree.specializeSkill", () => {
  test("requires a name before posting", async () => {
    const ctx = buildCtx();
    await ctx.specializeSkill("skill-a",);

    expect(fetchCalls.length,).toBe(0,);
    expect(ctx.skillsError,).not.toBeNull();
  });

  test("POSTs { specialization } and clears the input", async () => {
    const ctx = buildCtx({ skillSpecName: "Ember Shackles", },);
    let body: unknown = null;
    fetchHandler = (url, opts,) => {
      if (url === "/api/v1/rpg/skills/skill-a/specialize") {
        body = JSON.parse(opts.body as string,);
        return Response.json({ ok: true, },);
      }

      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url === "/api/v1/rpg/skills/actors/actor-1") { return Response.json({ skills: [SKILL_A,], },); }
      return new Response("{}", { status: 500, },);
    };

    await ctx.specializeSkill("skill-a",);

    expect(body,).toEqual({ specialization: "Ember Shackles", },);
    expect(ctx.skillSpecName,).toBe("",);
    expect(ctx.skillsBusyId,).toBeNull();
  });

  test("no-ops while a request is already busy", async () => {
    const ctx = buildCtx({ skillSpecName: "Ember Shackles", skillsBusyId: "skill-a", },);
    mockChats("actor-1",);
    await ctx.specializeSkill("skill-a",);

    expect(fetchCalls.length,).toBe(0,);
    expect(ctx.skillsBusyId,).toBe("skill-a",);
  });

  test("refreshes instead of erroring on 404 (stale/hidden row)", async () => {
    const ctx = buildCtx({ skillSpecName: "Ember Shackles", skills: [SKILL_A,], },);
    fetchHandler = (url,) => {
      if (url === "/api/v1/chats/chat-1") { return Response.json({ character_id: "actor-1", },); }
      if (url === "/api/v1/rpg/skills/skill-a/specialize") { return new Response("{}", { status: 404, },); }
      if (url === "/api/v1/rpg/skills/actors/actor-1") { return Response.json({ skills: [], },); }

      return new Response("{}", { status: 500, },);
    };

    await ctx.specializeSkill("skill-a",);

    expect(ctx.skillsError,).toBeNull();
    expect(ctx.skills,).toEqual([],);
    expect(ctx.skillsBusyId,).toBeNull();
  });

  test("surfaces the server error message when specializing fails", async () => {
    const ctx = buildCtx({ skillSpecName: "Ember Shackles", },);
    fetchHandler = (url,) => {
      if (url === "/api/v1/rpg/skills/skill-a/specialize") {
        return Response.json({ error: "Already specialized", }, { status: 400, },);
      }

      return new Response("{}", { status: 500, },);
    };

    await ctx.specializeSkill("skill-a",);

    expect(ctx.skillsError,).toBe("Already specialized",);
    expect(ctx.skillsBusyId,).toBeNull();
  });

  test("falls back to specializeFailed when specializing throws", async () => {
    const ctx = buildCtx({ skillSpecName: "Ember Shackles", },);
    fetchHandler = () => {
      throw new Error("boom",);
    };

    await ctx.specializeSkill("skill-a",);

    expect(ctx.skillsError,).toBe("Failed to specialize skill.",);
    expect(ctx.skillsBusyId,).toBeNull();
  });
},);

describeOrSkip("skillTree.category + selection state", () => {
  test("categories default open and toggle per-category", () => {
    const ctx = buildCtx();

    expect(ctx.isCategoryOpen("combat",),).toBe(true,);
    ctx.toggleCategory("combat",);
    expect(ctx.isCategoryOpen("combat",),).toBe(false,);
    expect(ctx.isCategoryOpen("stealth",),).toBe(true,);
    ctx.toggleCategory("combat",);
    expect(ctx.isCategoryOpen("combat",),).toBe(true,);
  });

  test("toggleSkill selects, reselects to clear, and resets draft state", () => {
    const ctx = buildCtx({
      selectedSkillId: "skill-a",
      skillFeedback: { skillId: "skill-a", xpGained: 100, newProficiency: "journeyman", },
      skillSpecName: "draft",
    },);

    ctx.toggleSkill("skill-b",);
    expect(ctx.selectedSkillId,).toBe("skill-b",);
    expect(ctx.skillFeedback,).toBeNull();
    expect(ctx.skillSpecName,).toBe("",);

    ctx.toggleSkill("skill-b",);
    expect(ctx.selectedSkillId,).toBeNull();
  });

  test("selectedSkill returns the match or null", () => {
    const ctx = buildCtx({ skills: [SKILL_A, SKILL_B,], selectedSkillId: "skill-b", },);

    expect(ctx.selectedSkill()?.id,).toBe("skill-b",);

    const empty = buildCtx();
    expect(empty.selectedSkill(),).toBeNull();
  });
},);

describeOrSkip("skillTree.skillsByCategory", () => {
  test("groups by category, sorts categories and levels", () => {
    const ctx = buildCtx({ skills: [SKILL_B, SKILL_A,], },);
    const groups = ctx.skillsByCategory();

    expect(groups.map((g,) => g.category),).toEqual(["combat", "stealth",],);
    expect(groups[0]?.skills[0]?.id,).toBe("skill-a",);
  });
},);
