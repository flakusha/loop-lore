// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness model discovery pane: read-only load, error state and rendering.
 * Resource contract: the fetch seam is restored after every test; no ports,
 * no subprocess, no DB, no writes to profiles or keys.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { type DiscoveredModel, loadModels, setFetch, } from "./api";
import { formatDiscoveredModel, HarnessModels, } from "./harness-models";

const LIVE: DiscoveredModel = {
  profile: "omp-main",
  harness: "opencode",
  model: "gpt-5",
  source: "harness",
  capabilities: {
    contextWindow: 200000,
    maxOutput: 32000,
    supportsTools: true,
    supportsVision: true,
    supportsThinking: true,
    modalities: ["text",],
  },
};

const STATIC: DiscoveredModel = {
  profile: "codex",
  harness: "codex",
  model: "o3",
  source: "static",
  reason: "no live connection",
  capabilities: null,
};

interface Call {
  path: string;
  method: string;
}

/** Answer model GETs from the fixture, recording path and method. */
function route(body: unknown,): Call[] {
  const calls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    calls.push({ path: new URL(url,).pathname, method: opts?.method ?? "GET", },);

    return { ok: true, data: body, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return calls;
}

/** A fetch stub that refuses every model read. */
function refuse(): void {
  const fetchStub = async () =>
    ({
      ok: false,
      error: new Error("forbidden",),
      status: 403,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("HarnessModels", () => {
  it("loads the canonical endpoint and keeps the rows", async () => {
    const calls = route({ items: [LIVE, STATIC,], },);
    const models = new HarnessModels();

    await models.load("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/harness/models", method: "GET", },);
    expect(models.getItems(),).toEqual([LIVE, STATIC,],);
  });

  it("reports a refusal as an empty list with an error message", async () => {
    refuse();
    const models = new HarnessModels();

    await models.load("tok",);

    expect(models.hasItems(),).toBe(false,);
    expect(models.loadError(),).toBe("admin only",);
    expect(models.render(60, true,),).toEqual([],);
  });

  it("renders both live and static rows with the tab hint", async () => {
    route({ items: [LIVE, STATIC,], },);
    const models = new HarnessModels();

    await models.load("tok",);
    const rows = models.render(60, true,).join("\n",);

    expect(rows,).toContain("Models ←",);
    expect(rows,).toContain("omp-main",);
    expect(rows,).toContain("opencode/gpt-5",);
    expect(rows,).toContain("no live connection",);
    expect(rows,).toContain("[Tab] switch list",);
  });

  it("escapes braces from the wire body in a row", () => {
    const line = formatDiscoveredModel({ ...STATIC, model: "{evil}", profile: "{prof}", },);

    expect(line,).toContain("{open}evil{close}",);
    expect(line,).toContain("{open}prof{close}",);
    expect(line,).not.toContain("{evil}",);
  });
});

describe("loadModels", () => {
  it("reads the models endpoint and passes the rows through", async () => {
    const calls = route({ items: [LIVE, STATIC,], },);

    const result = await loadModels("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/harness/models", method: "GET", },);
    expect(result,).toEqual({ ok: true, data: { items: [LIVE, STATIC,], }, },);
  });
});
