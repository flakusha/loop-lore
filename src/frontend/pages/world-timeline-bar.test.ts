// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for worldTimelineBarImpl's D5b methods (persist-on-switch,
 * inline rename, non-prime delete) with feFetch/ui stubbed at the module
 * seam and htmx/document/confirm stubbed on globalThis.
 */
import { afterEach, beforeEach, describe, expect, mock, test, } from "bun:test";
import { ISOLATED, } from "../../test-utils/isolate-only";

import type { WorldTimeline, WorldTimelineBarState, } from "./world-timeline-bar";
import "./world-timeline-bar";

interface FetchCall {
  url: string;
  opts: RequestInit;
}

let fetchCalls: FetchCall[] = [];
let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;
let toasts: string[] = [];
let htmxCalls: { method: string; url: string }[] = [];
let confirmAnswer = true;

mock.module("../fe-fetch", () => ({
  feFetch: async (url: string, opts: RequestInit = {},) => {
    fetchCalls.push({ url, opts, },);
    if (!fetchHandler) { return new Response("{}", { status: 200, },); }
    return fetchHandler(url, opts,);
  },
}),);

mock.module("../ui", () => ({
  showToast: (_kind: string, message: string,) => {
    toasts.push(message,);
  },
  t: (key: string,) => key,
}),);

const g = globalThis as unknown as Record<string, unknown>;
const realHtmx = g.htmx;
const realDocument = g.document;
const realConfirm = g.confirm;

const PRIME: WorldTimeline = {
  id: "prime-1",
  world_id: "w1",
  name: "Prime",
  description: null,
  is_prime: 1,
  created_at: "2026-01-01T00:00:00Z",
  eventCount: 3,
};

const FORK: WorldTimeline = { ...PRIME, id: "fork-1", name: "Fork", is_prime: 0, };

/** @param over - state overrides */
function makeBar(over: Partial<WorldTimelineBarState> = {},): WorldTimelineBarState {
  const factory = g.worldTimelineBar as (id: string,) => WorldTimelineBarState;
  return Object.assign(factory("w1",), over,);
}

/** Flush fire-and-forget promise chains. */
async function tick(): Promise<void> {
  await Promise.resolve();
}

beforeEach(() => {
  fetchCalls = [];
  fetchHandler = null;
  toasts = [];
  htmxCalls = [];
  confirmAnswer = true;
  g.htmx = {
    ajax: (method: string, url: string,) => {
      htmxCalls.push({ method, url, },);
    },
  };

  // #world-detail exists (switch proceeds); #toast-container absent so the
  // real showToast (ui mock does not replace an already-loaded module in a
  // shared bun worker) no-ops instead of touching createElement.
  g.document = { querySelector: (sel: string,) => sel === "#world-detail" ? {} : null, };
  g.confirm = () => confirmAnswer;
},);

afterEach(() => {
  g.htmx = realHtmx;
  g.document = realDocument;
  g.confirm = realConfirm;
  fetchHandler = null;
},);

describe("worldTimelineBar persistSelection (D5b)", () => {
  test("switchTimeline POSTs the select endpoint fire-and-forget and still swaps", async () => {
    const bar = makeBar({ timelines: [PRIME, FORK,], selectedTimeline: "fork-1", },);

    await bar.switchTimeline();
    await tick();

    expect(fetchCalls,).toHaveLength(1,);
    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/timelines/fork-1/select",);
    expect(fetchCalls[0]!.opts.method,).toBe("POST",);
    expect(htmxCalls,).toEqual([
      { method: "GET", url: "/dynamic/worlds/w1/detail?timeline=fork-1", },
    ],);
  });

  test("a failed select persist warns only — the swap still happens", async () => {
    fetchHandler = () => new Response("no", { status: 500, },);
    const bar = makeBar({ timelines: [PRIME, FORK,], selectedTimeline: "fork-1", },);

    await bar.switchTimeline();
    await tick();

    expect(htmxCalls,).toHaveLength(1,);
    expect(bar.selectedTimeline,).toBe("fork-1",);
  });

  test("persistSelection is a no-op with no selection", async () => {
    const bar = makeBar({ timelines: [], selectedTimeline: "", },);
    bar.persistSelection();
    await tick();
    expect(fetchCalls,).toHaveLength(0,);
  });
});

describe("worldTimelineBar inline rename (D5b)", () => {
  test("startRename seeds the draft; renameTimeline PUTs {name} and updates the row", async () => {
    fetchHandler = () =>
      Response.json({
        data: { ...FORK, name: "Renamed Fork", },
      },);

    const bar = makeBar({ timelines: [PRIME, FORK,], selectedTimeline: "fork-1", },);

    bar.startRename(FORK,);
    expect(bar.editingId,).toBe("fork-1",);
    expect(bar.editingName,).toBe("Fork",);

    bar.editingName = "  Renamed Fork  ";
    await bar.renameTimeline();

    expect(fetchCalls[0]!.url,).toBe("/api/v1/worlds/w1/timelines/fork-1",);
    expect(fetchCalls[0]!.opts.method,).toBe("PUT",);
    expect(JSON.parse(String(fetchCalls[0]!.opts.body,),),).toEqual({ name: "Renamed Fork", },);
    expect(bar.timelines.find((tl,) => tl.id === "fork-1")?.name,).toBe("Renamed Fork",);
    expect(bar.editingId,).toBe("",);
  });

  test("renameTimeline surfaces the server message and keeps editing on failure", async () => {
    fetchHandler = () => Response.json({ message: "name taken", }, { status: 400, },);
    const bar = makeBar({ timelines: [PRIME, FORK,], },);
    bar.startRename(FORK,);
    bar.editingName = "Whatever";

    await bar.renameTimeline();

    // The ui mock only replaces the real module under per-file isolation;
    // in a shared worker the real showToast no-ops against the stub DOM.
    expect(ISOLATED ? toasts[0] : undefined,).toBe(ISOLATED ? "name taken" : undefined,);
    expect(bar.editingId,).toBe("fork-1",);
    expect(bar.timelines.find((tl,) => tl.id === "fork-1")?.name,).toBe("Fork",);
  });

  test("cancelRename clears the editing state without a request", () => {
    const bar = makeBar({ timelines: [PRIME, FORK,], },);
    bar.startRename(FORK,);
    bar.cancelRename();
    expect(bar.editingId,).toBe("",);
    expect(bar.editingName,).toBe("",);
    expect(fetchCalls,).toHaveLength(0,);
  });
});

describe("worldTimelineBar deleteTimeline (D5b)", () => {
  test("deletes a non-prime timeline and reselects prime (with fragment swap)", async () => {
    fetchHandler = (url,) =>
      url.endsWith("/select",)
        ? Response.json({ data: { worldId: "w1", timelineId: "prime-1", }, },)
        : new Response(null, { status: 204, },);

    const bar = makeBar({ timelines: [PRIME, FORK,], selectedTimeline: "fork-1", },);

    await bar.deleteTimeline(FORK,);

    expect(fetchCalls.map((c,) => `${c.opts.method} ${c.url}`),).toEqual([
      "DELETE /api/v1/worlds/w1/timelines/fork-1",
      "POST /api/v1/worlds/w1/timelines/prime-1/select",
    ],);

    expect(bar.timelines.map((tl,) => tl.id),).toEqual(["prime-1",],);
    expect(bar.selectedTimeline,).toBe("prime-1",);
    expect(htmxCalls,).toEqual([
      { method: "GET", url: "/dynamic/worlds/w1/detail?timeline=prime-1", },
    ],);
  });

  test("refuses to delete the prime timeline client-side", async () => {
    const bar = makeBar({ timelines: [PRIME, FORK,], selectedTimeline: "prime-1", },);

    await bar.deleteTimeline(PRIME,);

    expect(fetchCalls,).toHaveLength(0,);
    expect(bar.timelines,).toHaveLength(2,);
  });

  test("a declined confirmation sends no DELETE", async () => {
    confirmAnswer = false;
    const bar = makeBar({ timelines: [PRIME, FORK,], selectedTimeline: "fork-1", },);

    await bar.deleteTimeline(FORK,);

    expect(fetchCalls,).toHaveLength(0,);
    expect(bar.timelines,).toHaveLength(2,);
  });

  test("deleting an unselected fork does not reselect", async () => {
    fetchHandler = () => new Response(null, { status: 204, },);
    const bar = makeBar({ timelines: [PRIME, FORK,], selectedTimeline: "prime-1", },);

    await bar.deleteTimeline(FORK,);

    expect(bar.selectedTimeline,).toBe("prime-1",);
    expect(htmxCalls,).toHaveLength(0,);
    expect(fetchCalls,).toHaveLength(1,);
  });
});
