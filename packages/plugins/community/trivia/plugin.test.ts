// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trivia contract tests — the assistant-facing tool copy and the route
 * validators must enforce the SAME rules.
 *
 * The tool schema is the copy the assistant reads; the routes are the truth it
 * has to satisfy. A value the tool advertises but the route rejects (or the
 * other way round) breaks the contract: the assistant sends a request the API
 * cannot fulfil.
 */

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { dispatchPluginRoute, registry, } from "../../../../src/plugins/loader";
import type {
  PluginContext,
  RouteDefinition,
  ToolDefinition,
  ToolExecutionContext,
} from "../../../../src/plugins/types";
import { plugin, } from "./plugin";
import { handleAnswer, handleCategories, handleStart, } from "./routes";

const START_URL = "http://x/api/v1/trivia/start";
const ANSWER_URL = "http://x/api/v1/trivia/answer";
const CATEGORIES_URL = "http://x/api/v1/trivia/categories";

/** The tool the plugin registers. */
function collectTool(): ToolDefinition {
  let tool: ToolDefinition | undefined;
  const ctx = {
    registerApiRoute: () => {},
    registerTool: (t: ToolDefinition,) => {
      tool = t;
    },
    registerAgentRole: () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, },
  } as unknown as PluginContext;

  void plugin.onLoad?.(ctx,);
  if (!tool) throw new Error("trivia registered no tool",);
  return tool;
}

/** The values a tool property advertises. */
function advertisedEnum(tool: ToolDefinition, property: string,): string[] {
  const schema = tool.parameters as { properties?: Record<string, { enum?: string[] }> };
  const entry = schema.properties?.[property];
  if (!entry?.enum) throw new Error(`tool advertises no enum for ${property}`,);
  return entry.enum;
}

/** Read a JSON body from a Response. */
async function json(res: Response | null,): Promise<Record<string, unknown>> {
  if (!res) throw new Error("expected Response, got null",);
  return (await res.json()) as Record<string, unknown>;
}

/** Capture the routes the plugin registers without running real hooks. */
function collectRoutes(): RouteDefinition[] {
  const routes: RouteDefinition[] = [];
  const ctx = {
    registerApiRoute: (r: RouteDefinition,) => routes.push(r,),
    registerTool: () => {},
    registerAgentRole: () => {},
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, },
  } as unknown as PluginContext;

  void plugin.onLoad?.(ctx,);
  return routes;
}

describe("trivia tool copy vs route truth", () => {
  test("every advertised category is accepted by the start route", async () => {
    const categories = advertisedEnum(collectTool(), "category",);
    expect(categories.length,).toBeGreaterThan(0,);
    for (const category of categories) {
      const res = await handleStart(
        new Request(START_URL, { method: "POST", body: JSON.stringify({ category, },), },),
      );

      expect(res!.status,).toBe(200,);
    }
  });

  test("a category the tool does not advertise is rejected with the advertised list", async () => {
    const tool = collectTool();
    const res = await handleStart(
      new Request(START_URL, { method: "POST", body: JSON.stringify({ category: "sports", },), },),
    );

    expect(res!.status,).toBe(400,);
    const body = await json(res,);
    for (const category of advertisedEnum(tool, "category",)) {
      expect(body.error,).toContain(category,);
    }
  });

  test("every advertised difficulty is accepted by the start route", async () => {
    const difficulties = advertisedEnum(collectTool(), "difficulty",);
    expect(difficulties.length,).toBeGreaterThan(0,);
    for (const difficulty of difficulties) {
      const res = await handleStart(
        new Request(START_URL, { method: "POST", body: JSON.stringify({ difficulty, },), },),
      );

      expect(res!.status,).toBe(200,);
    }
  });

  test("a difficulty the tool does not advertise is rejected with the advertised list", async () => {
    const tool = collectTool();
    const res = await handleStart(
      new Request(START_URL, { method: "POST", body: JSON.stringify({ difficulty: "impossible", },), },),
    );

    expect(res!.status,).toBe(400,);
    const body = await json(res,);
    for (const difficulty of advertisedEnum(tool, "difficulty",)) {
      expect(body.error,).toContain(difficulty,);
    }
  });

  test("the tool and the route reject the same category with the same message", async () => {
    const tool = collectTool();
    const toolResult = await tool.handler({ action: "start", category: "sports", },);
    const res = await handleStart(
      new Request(START_URL, { method: "POST", body: JSON.stringify({ category: "sports", },), },),
    );

    expect(res!.status,).toBe(400,);
    const body = await json(res,);
    expect(toolResult.isError,).toBe(true,);
    expect(toolResult.content,).toBe(body.error,);
  });

  test("the categories endpoint lists exactly the advertised categories and difficulties", async () => {
    const tool = collectTool();
    const body = await json(await handleCategories(new Request(CATEGORIES_URL, { method: "GET", },),),);
    const categories = body.categories as Array<{ id: string }>;
    expect(categories.map((c,) => c.id),).toEqual(advertisedEnum(tool, "category",),);
    expect(body.difficulties,).toEqual(advertisedEnum(tool, "difficulty",),);
  });

  test("the categories copy names every advertised category", async () => {
    const tool = collectTool();
    const result = await tool.handler({ action: "categories", },);
    for (const category of advertisedEnum(tool, "category",)) {
      expect(result.content,).toContain(category,);
    }
  });

  test("a session is bound to the caller that started it", async () => {
    const owner = { userId: "u-owner", userRole: "user", };
    const started = await handleStart(new Request(START_URL, { method: "POST", body: JSON.stringify({},), },), owner,);

    const { sessionId, } = await json(started,);

    const answer = (caller?: { userId: string | null; userRole: string | null },) =>
      handleAnswer(
        new Request(ANSWER_URL, { method: "POST", body: JSON.stringify({ sessionId, answerIndex: 0, },), },),
        caller,
      );

    // A foreign caller gets the same 404 as an unknown session.
    expect((await answer({ userId: "u-intruder", userRole: "user", },))!.status,).toBe(404,);
    expect((await answer(owner,))!.status,).toBe(200,);
  });

  test("the start copy does not leak the session object with its answers", async () => {
    const result = await collectTool().handler({ action: "start", },);
    expect(Object.keys(result.metadata ?? {},),).toEqual(["sessionId",],);
  });

  test("the answer copy names every body field the route requires", async () => {
    const tool = collectTool();
    const result = await tool.handler({ action: "answer", },);
    expect(result.content,).toContain("sessionId",);
    expect(result.content,).toContain("answerIndex",);

    const missingIndex = await handleAnswer(
      new Request(ANSWER_URL, { method: "POST", body: JSON.stringify({ sessionId: "no-such-session", },), },),
    );

    expect(missingIndex!.status,).toBe(400,);

    const missingSession = await handleAnswer(
      new Request(ANSWER_URL, { method: "POST", body: JSON.stringify({ answerIndex: 0, },), },),
    );

    expect(missingSession!.status,).toBe(400,);
  });

  test("the tool answers through the session store that start filled", async () => {
    const tool = collectTool();
    const owner = { actorId: "u-tool", } as ToolExecutionContext;

    const started = await tool.handler({ action: "start", }, owner,);
    const sessionId = (started.metadata as { sessionId: string }).sessionId;
    expect(sessionId,).toBeTruthy();

    // A tool-started session is owned by the acting actor, like the route.
    const foreign = await tool.handler(
      { action: "answer", sessionId, answerIndex: 0, },
      { actorId: "u-other", } as ToolExecutionContext,
    );

    expect(foreign.isError,).toBe(true,);

    const answered = await tool.handler({ action: "answer", sessionId, answerIndex: 0, }, owner,);
    expect(answered.isError,).toBeFalsy();
    expect(answered.content,).toContain("Score:",);
  });

  test("the tool rejects fractional and negative answerIndex like the route", async () => {
    const tool = collectTool();
    for (const answerIndex of [0.5, -1,]) {
      const result = await tool.handler({ action: "answer", sessionId: "s", answerIndex, },);
      expect(result.isError,).toBe(true,);
      expect(result.content,).toContain("non-negative integer",);
    }

    const res = await handleAnswer(
      new Request(ANSWER_URL, { method: "POST", body: JSON.stringify({ sessionId: "s", answerIndex: 0.5, },), },),
    );

    expect(res!.status,).toBe(400,);
  });
});

describe("trivia route gating", () => {
  beforeEach(() => {
    registry.register({
      manifest: { name: "trivia", version: "1", description: "d", author: "t", },
      origin: "community",
      directory: "test",
    },);

    registry.setEnabled("trivia", true,);
    registry.addRoutes("trivia", collectRoutes(),);
  },);

  afterEach(() => {
    registry.unregisterAll();
  },);

  test("all registrations declare requiresAuth (no anonymous access)", () => {
    const routes = collectRoutes();
    expect(routes,).toHaveLength(3,);
    for (const r of routes) {
      expect(["/api/v1/trivia/start", "/api/v1/trivia/answer", "/api/v1/trivia/categories",],).toContain(r.path,);

      expect(r.requiresAuth,).toBe(true,);
    }
  });

  test("anonymous POST /start is denied by the registry gate", async () => {
    const res = await dispatchPluginRoute({ request: new Request(START_URL, { method: "POST", body: "{}", },), },);

    expect(res?.status,).toBe(401,);
  });

  test("anonymous POST /answer is denied by the registry gate", async () => {
    const res = await dispatchPluginRoute({
      request: new Request(ANSWER_URL, {
        method: "POST",
        body: JSON.stringify({ sessionId: "s", answerIndex: 0, },),
      },),
    },);

    expect(res?.status,).toBe(401,);
  });

  test("anonymous GET /categories is denied by the registry gate", async () => {
    const res = await dispatchPluginRoute({ request: new Request(CATEGORIES_URL,), },);

    expect(res?.status,).toBe(401,);
  });

  test("authenticated caller reaches the handler", async () => {
    const res = await dispatchPluginRoute({
      request: new Request(START_URL, { method: "POST", body: "{}", },),
      caller: { userId: "u1", userRole: "user", },
    },);

    expect(res?.status,).toBe(200,);
  });
});
