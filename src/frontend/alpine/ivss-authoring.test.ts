// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Authoring tree client: `init()` is the only session-gated load, and every
 * tree write goes through `apiFetch` (never bare fetch) with the wire shapes
 * the IVSS routes own. The fetch stub records URLs + bodies; nothing reaches
 * the network.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import "./i18n.test-helper";
import {
  CutType,
  ScenarioStatus,
  SceneMode,
  SceneStatus,
} from "../../db/enums-generation";
import { ivssAuthoring, } from "./ivss-authoring";
import type {
  IvssScenarioDetail,
  IvssScenarioSummary,
  IvssScene,
} from "./ivss-authoring-types";

const host = globalThis as unknown as {
  fetch: typeof fetch;
  document: { querySelector: (sel: string,) => unknown; cookie?: string };
  __USER_ID?: string;
  confirm?: (message?: string,) => boolean;
};

const realFetch = host.fetch;
const realDocument = host.document;
const realUserId = host.__USER_ID;
const realConfirm = host.confirm;

afterEach(() => {
  host.fetch = realFetch;
  host.document = realDocument;
  if (realUserId === undefined) {
    delete host.__USER_ID;
  } else {
    host.__USER_ID = realUserId;
  }

  if (realConfirm === undefined) {
    delete host.confirm;
  } else {
    host.confirm = realConfirm;
  }
},);

interface CapturedCall {
  url: string;
  method: string;
  body: string;
}

/** Capture apiFetch calls and answer every one with canned JSON. */
function stubNetwork(responder: (url: string,) => unknown,): CapturedCall[] {
  const calls: CapturedCall[] = [];
  host.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    const url = String(input,);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : "",
    },);

    return new Response(JSON.stringify(responder(url,),), {
      status: 200,
      headers: { "Content-Type": "application/json", },
    },);
  }) as typeof fetch;

  // feFetch reads the CSRF meta tag/cookie before every request.
  host.document = { querySelector: () => null, cookie: "", };
  return calls;
}

const CREATED_AT = "2026-01-01T00:00:00.000Z";

function sceneRow(id: string, sortOrder: number,): IvssScene {
  return {
    id,
    scenarioId: "s1",
    sortOrder,
    locationId: null,
    mode: SceneMode.TextToVideo,
    durationFrames: 120,
    fps: 24,
    seed: null,
    status: SceneStatus.Planned,
    generatedAssetId: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    shots: [],
    fragments: [],
  };
}

function scenarioTree(): IvssScenarioDetail {
  return {
    id: "s1",
    worldId: "w1",
    title: "Demo",
    status: ScenarioStatus.Draft,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    scenes: [sceneRow("scene-a", 0,), sceneRow("scene-b", 1,), sceneRow("scene-c", 2,),],
    references: [],
    docs: [],
  };
}

describe("ivssAuthoring", () => {
  test("registers a global so x-data can call ivssAuthoring()", () => {
    expect((globalThis as unknown as Record<string, unknown>).ivssAuthoring,).toBe(
      ivssAuthoring,
    );
  });

  test("init loads the scenario list", async () => {
    const listed = [{
      id: "s1",
      worldId: "w1",
      title: "Demo",
      status: ScenarioStatus.Draft,
      updatedAt: CREATED_AT,
    },];

    const calls = stubNetwork(() => listed);
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();

    await page.init();

    expect(calls.map((call,) => call.url),).toEqual(["/api/v1/ivss/scenarios",],);
    expect(page.scenarios,).toEqual(listed,);
    expect(page.error,).toBe("",);
  });

  test("addScene posts the scene draft to the scenario's scene endpoint", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.addScene();

    expect(calls[0]?.url,).toBe("/api/v1/ivss/scenarios/s1/scenes",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({
      mode: SceneMode.TextToVideo,
      durationFrames: 120,
      fps: 24,
    },);

    expect(calls[1]?.url,).toBe("/api/v1/ivss/scenarios/s1",);
  });

  test("move posts the expected ordered ids and reloads the tree", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.move("scene", "scene-b", -1,);

    expect(calls[0]?.url,).toBe("/api/v1/ivss/reorder",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({
      kind: "scene",
      ids: ["scene-b", "scene-a", "scene-c",],
    },);

    expect(calls[1]?.url,).toBe("/api/v1/ivss/scenarios/s1",);
  });

  test("no fetch happens without a user", async () => {
    const calls = stubNetwork(() => []);
    delete host.__USER_ID;
    const page = ivssAuthoring();

    await page.init();

    expect(calls,).toEqual([],);
    expect(page.error,).toContain("Sign in",);
  });

  test("createScenario posts the draft and selects the new scenario", async () => {
    const calls = stubNetwork((url,) => url === "/api/v1/ivss/scenarios" ? { id: "s2", } : scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.draftScenario = { worldId: "w1", title: "New", };

    await page.createScenario();

    expect(calls[0]?.url,).toBe("/api/v1/ivss/scenarios",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({
      worldId: "w1",
      title: "New",
    },);

    expect(page.scenarioId,).toBe("s2",);
  });

  test("addShot posts the shot draft to the scene endpoint", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.addShot("scene-a",);

    expect(calls[0]?.url,).toBe("/api/v1/ivss/scenes/scene-a/shots",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({
      startMs: 0,
      endMs: 2000,
      description: "",
      cutType: page.draftShot.cutType,
    },);
  });

  test("addFragment binds the fragment to a shot when given", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.addFragment("scene-a", "shot-1",);

    expect(calls[0]?.url,).toBe("/api/v1/ivss/scenes/scene-a/fragments",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toMatchObject({
      operation: page.draftFragment.operation,
      shotId: "shot-1",
    },);
  });

  test("remove deletes the row after confirm", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    host.confirm = () => true;
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.remove("scene", "scene-a",);

    expect(calls[0]?.url,).toBe("/api/v1/ivss/scenes/scene-a",);
    expect(calls[0]?.method,).toBe("DELETE",);
  });

  test("shotsFor lists only the selected scene's shots", () => {
    const page = ivssAuthoring();
    const tree = scenarioTree();
    tree.scenes[0]!.shots = [{
      id: "shot-a1",
      sceneId: "scene-a",
      sortOrder: 0,
      startMs: 0,
      endMs: 1000,
      description: "",
      cutType: CutType.HardCut,
      cameraJson: null,
      narration: null,
    },];

    page.tree = tree;

    expect(page.shotsFor("scene-a",).map((shot,) => shot.id),).toEqual(["shot-a1",],);
    expect(page.shotsFor("scene-b",),).toEqual([],);
    expect(page.shotsFor("",),).toEqual([],);
  });

  test("changing the fragment scene resets the picked shot", () => {
    const page = ivssAuthoring();
    page.draftFragment.sceneId = "scene-a";
    page.draftFragment.shotId = "shot-a1";

    page.onFragmentSceneChange();

    expect(page.draftFragment.shotId,).toBe("",);
    expect(page.draftFragment.sceneId,).toBe("scene-a",);
  });

  test("failed writes surface the error and clear busy", async () => {
    stubNetwork(() => {
      throw new Error("down",);
    },);

    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.addScene();

    expect(page.error,).toBe("down",);
    expect(page.busy,).toBe(false,);
  });

  test("move ignores unknown shot and fragment ids", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.move("shot", "nope", 1,);
    await page.move("fragment", "nope", 1,);

    expect(calls,).toEqual([],);
  });

  test("a stale tree response cannot overwrite the newly selected scenario tree", async () => {
    type Gate = { promise: Promise<Response>; resolve: (r: Response,) => void };
    const makeGate = (): Gate => {
      const { promise, resolve, } = Promise.withResolvers<Response>();
      return { promise, resolve, };
    };

    const gates: Record<string, Gate> = {
      "/api/v1/ivss/scenarios/a": makeGate(),
      "/api/v1/ivss/scenarios/b": makeGate(),
    };

    host.fetch = (async (input: string | URL | Request,) => {
      const gate = gates[String(input,)];
      if (gate) { return gate.promise; }
      return new Response("{}", { status: 200, },);
    }) as unknown as typeof fetch;

    host.document = { querySelector: () => null, cookie: "", };
    const page = ivssAuthoring();

    page.scenarioId = "a";
    const slow = page.loadTree();
    page.scenarioId = "b";
    const fast = page.loadTree();

    gates["/api/v1/ivss/scenarios/b"]?.resolve(
      new Response(JSON.stringify({ id: "b", } as unknown as IvssScenarioDetail,), { status: 200, },),
    );

    await fast;
    // The first request resolves last, so its payload is stale.
    gates["/api/v1/ivss/scenarios/a"]?.resolve(
      new Response(JSON.stringify({ id: "a", },), { status: 200, },),
    );

    await slow;

    expect(page.tree,).toEqual({ id: "b", } as unknown as IvssScenarioDetail,);
  });

  test("a stale scenario list response cannot overwrite the newer list", async () => {
    type Gate = { promise: Promise<Response>; resolve: (r: Response,) => void };
    const makeGate = (): Gate => {
      const { promise, resolve, } = Promise.withResolvers<Response>();
      return { promise, resolve, };
    };

    const first = makeGate();
    const second = makeGate();
    let listCalls = 0;
    host.fetch = (async () => {
      listCalls += 1;
      return listCalls === 1 ? first.promise : second.promise;
    }) as unknown as typeof fetch;

    host.document = { querySelector: () => null, cookie: "", };
    const page = ivssAuthoring();

    const slow = page.loadScenarios();
    const fast = page.loadScenarios();

    // Newest request resolves first, then the stale one.
    second.resolve(
      new Response(JSON.stringify([{ id: "new", },] as unknown as IvssScenarioSummary[],), { status: 200, },),
    );

    await fast;
    first.resolve(new Response(JSON.stringify([{ id: "old", },],), { status: 200, },),);
    await slow;

    expect(page.scenarios,).toEqual([{ id: "new", },] as unknown as IvssScenarioSummary[],);
  });

  test("a failing stale tree request does not surface its error on the new selection", async () => {
    type Gate = { promise: Promise<Response>; resolve: (r: Response,) => void };
    const makeGate = (): Gate => {
      const { promise, resolve, } = Promise.withResolvers<Response>();
      return { promise, resolve, };
    };

    const gates: Record<string, Gate> = {
      "/api/v1/ivss/scenarios/a": makeGate(),
      "/api/v1/ivss/scenarios/b": makeGate(),
    };

    host.fetch = (async (input: string | URL | Request,) => {
      const gate = gates[String(input,)];
      if (gate) { return gate.promise; }
      return new Response("{}", { status: 200, },);
    }) as unknown as typeof fetch;

    host.document = { querySelector: () => null, cookie: "", };
    const page = ivssAuthoring();

    page.scenarioId = "a";
    const slow = page.loadTree();
    page.scenarioId = "b";
    const fast = page.loadTree();

    gates["/api/v1/ivss/scenarios/b"]?.resolve(
      new Response(JSON.stringify({ id: "b", } as unknown as IvssScenarioDetail,), { status: 200, },),
    );

    await fast;
    gates["/api/v1/ivss/scenarios/a"]?.resolve(new Response("boom", { status: 500, },),);
    await slow;

    expect(page.error,).toBe("",);
    expect(page.tree,).toEqual({ id: "b", } as unknown as IvssScenarioDetail,);
  });

  test("runFragment posts to the fragment run endpoint and records the job", async () => {
    const calls = stubNetwork((url,) =>
      url.endsWith("/run",)
        ? { jobId: "job-1", fragmentId: "frag-1", status: "pending", }
        : scenarioTree()
    );

    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.runFragment("frag-1",);

    expect(calls[0]?.url,).toBe("/api/v1/ivss/fragments/frag-1/run",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({},);
    expect(page.runJob,).toEqual({ fragmentId: "frag-1", jobId: "job-1", },);
    expect(calls[1]?.url,).toBe("/api/v1/ivss/scenarios/s1",);
    expect(page.error,).toBe("",);
  });

  test("startAssembly posts the assembly draft and loads the assembly list", async () => {
    const row = {
      id: "asm-1",
      scenario_id: "s1",
      version: 1,
      status: "pending",
      workflow_id: "wf",
      workflow_hash: "sha256:seed",
      workflow_version: "v1",
      fragment_ids: "[]",
      cut_points: "[]",
      output_asset_id: null,
      error: null,
      created_at: CREATED_AT,
      updated_at: CREATED_AT,
    };

    const calls = stubNetwork((url,) =>
      url.endsWith("/assembly",)
        ? { assemblyId: "asm-1", status: "pending", }
        : [row,]
    );

    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.draftAssembly = { workflowId: "wf", workflowHash: "sha256:seed", workflowVersion: "v1", };

    await page.startAssembly();

    expect(calls[0]?.url,).toBe("/api/v1/ivss/scenarios/s1/assembly",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({
      workflowId: "wf",
      workflowHash: "sha256:seed",
      workflowVersion: "v1",
    },);

    expect(calls[1]?.url,).toBe("/api/v1/ivss/scenarios/s1/assemblies",);
    expect(page.assemblies,).toEqual([row,],);
  });

  test("runFragment and startAssembly surface failures and clear busy", async () => {
    stubNetwork(() => {
      throw new Error("run down",);
    },);

    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();

    await page.runFragment("frag-1",);
    expect(page.error,).toBe("run down",);
    expect(page.busy,).toBe(false,);
    expect(page.runJob,).toBeNull();

    await page.startAssembly();
    expect(page.error,).toBe("run down",);
    expect(page.busy,).toBe(false,);
  });

  test("patchScene sends only whitelisted keys and reloads tree", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();
    await page.patchScene(
      "scene-a",
      { sortOrder: 5, fps: 30, seed: "abc", status: SceneStatus.Planned, mode: SceneMode.TextToVideo, } as never,
    );

    expect(calls[0]?.url,).toBe("/api/v1/ivss/scenes/scene-a",);
    expect(calls[0]?.method,).toBe("PATCH",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({
      sortOrder: 5,
      fps: 30,
      seed: "abc",
      status: SceneStatus.Planned,
      mode: SceneMode.TextToVideo,
    },);

    expect(calls[1]?.url,).toBe("/api/v1/ivss/scenarios/s1",);
  });

  test("patchShot sends only whitelisted keys", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();
    await page.patchShot(
      "shot-1",
      { startMs: 100, endMs: 900, description: "x", cutType: CutType.HardCut, narration: "n", } as never,
    );

    expect(calls[0]?.url,).toBe("/api/v1/ivss/shots/shot-1",);
    expect(calls[0]?.method,).toBe("PATCH",);
    expect(JSON.parse(calls[0]?.body ?? "null",),).toEqual({
      startMs: 100,
      endMs: 900,
      description: "x",
      cutType: CutType.HardCut,
      narration: "n",
    },);
  });

  test("patchFragment strips forbidden status/output fields", async () => {
    const calls = stubNetwork(() => scenarioTree());
    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";
    page.tree = scenarioTree();
    await page.patchFragment(
      "frag-1",
      {
        promptSnapshot: "p",
        caption: "c",
        sortOrder: 3,
        status: "ready",
        outputAssetId: "o1",
        latentAssetId: "l1",
      } as never,
    );

    expect(calls[0]?.url,).toBe("/api/v1/ivss/fragments/frag-1",);
    expect(calls[0]?.method,).toBe("PATCH",);
    const body = JSON.parse(calls[0]?.body ?? "null",) as Record<string, unknown>;
    expect(body,).toEqual({ promptSnapshot: "p", caption: "c", sortOrder: 3, },);
    expect(body,).not.toHaveProperty("status",);
    expect(body,).not.toHaveProperty("outputAssetId",);
  });

  test("loadAssemblies surfaces failures", async () => {
    stubNetwork(() => {
      throw new Error("list down",);
    },);

    host.__USER_ID = "user-1";
    const page = ivssAuthoring();
    page.scenarioId = "s1";

    await page.loadAssemblies();

    expect(page.error,).toBe("list down",);
  });
});
