// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { adminWorldEvents, } from "./admin-world-events";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

const ROW = {
  id: "ev-1",
  world_id: "w-1",
  event_type: "location:discovered",
  subject_id: "loc-1",
  actor_id: null,
  payload: "{}",
  tick_index: 3,
  created_at: "2026-01-01T00:00:00Z",
};

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({ data: [], total: 0, page: 1, pageSize: 50, },);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  adminWorldEvents.worldEvents = [];
  adminWorldEvents.worldEventsPage = 1;
  adminWorldEvents.worldEventsTotal = 0;
  adminWorldEvents.worldEventsWorldId = "";
  adminWorldEvents.worldEventsType = "";
  adminWorldEvents.loadingWorldEvents = false;
  adminWorldEvents.worldEventsError = "";
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

test("loadWorldEvents loads rows for the chosen world", async () => {
  handler = async () => Response.json({ data: [ROW,], total: 1, page: 1, pageSize: 50, },);
  adminWorldEvents.worldEventsWorldId = "w-1";

  await adminWorldEvents.loadWorldEvents();

  expect(calls[0]?.url,).toContain("/api/v1/admin/world-events?world_id=w-1",);
  expect(adminWorldEvents.worldEvents,).toEqual([ROW,],);
  expect(adminWorldEvents.worldEventsTotal,).toBe(1,);
  expect(adminWorldEvents.worldEventsError,).toBe("",);
  expect(adminWorldEvents.loadingWorldEvents,).toBe(false,);
});

test("loadWorldEvents surfaces the server reason and clears stale rows on failure", async () => {
  adminWorldEvents.worldEvents = [ROW,];
  adminWorldEvents.worldEventsTotal = 1;
  adminWorldEvents.worldEventsWorldId = "w-1";
  handler = async () => {
    throw Object.assign(new Error("HTTP 500",), { status: 500, body: { error: "world tick unavailable", }, },);
  };

  await adminWorldEvents.loadWorldEvents();

  expect(adminWorldEvents.worldEventsError,).toBe("world tick unavailable",);
  expect(adminWorldEvents.worldEvents,).toEqual([],);
  expect(adminWorldEvents.worldEventsTotal,).toBe(0,);
  expect(adminWorldEvents.loadingWorldEvents,).toBe(false,);
});

test("loadWorldEvents clears a prior error on retry", async () => {
  adminWorldEvents.worldEventsWorldId = "w-1";
  adminWorldEvents.worldEventsError = "old error";
  handler = async () => Response.json({ data: [ROW,], total: 1, page: 1, pageSize: 50, },);

  await adminWorldEvents.loadWorldEvents();

  expect(adminWorldEvents.worldEventsError,).toBe("",);
  expect(adminWorldEvents.worldEvents,).toEqual([ROW,],);
});

test("loadWorldEvents discards a stale response that resolves after a newer load", async () => {
  const firstResponse = Promise.withResolvers<Response>();
  let n = 0;
  handler = () => {
    n++;
    if (n === 1) { return firstResponse.promise; }
    return Promise.resolve(
      Response.json({ data: [{ ...ROW, id: "ev-new", },], total: 1, page: 1, pageSize: 50, },),
    );
  };

  adminWorldEvents.worldEventsWorldId = "w-1";
  const first = adminWorldEvents.loadWorldEvents();
  adminWorldEvents.worldEventsWorldId = "w-2";
  await adminWorldEvents.loadWorldEvents();
  firstResponse.resolve(
    Response.json({ data: [{ ...ROW, id: "ev-old", },], total: 1, page: 1, pageSize: 50, },),
  );

  await first;

  expect(adminWorldEvents.worldEvents.map((e,) => e.id),).toEqual(["ev-new",],);
  expect(adminWorldEvents.loadingWorldEvents,).toBe(false,);
});

test("loadWorldEvents skips the request and clears state without a world id", async () => {
  adminWorldEvents.worldEvents = [ROW,];
  adminWorldEvents.worldEventsTotal = 1;
  adminWorldEvents.worldEventsError = "old error";
  adminWorldEvents.loadingWorldEvents = true;
  adminWorldEvents.worldEventsWorldId = "   ";

  await adminWorldEvents.loadWorldEvents();

  expect(calls,).toEqual([],);
  expect(adminWorldEvents.worldEvents,).toEqual([],);
  expect(adminWorldEvents.worldEventsTotal,).toBe(0,);
  expect(adminWorldEvents.worldEventsError,).toBe("",);
  expect(adminWorldEvents.loadingWorldEvents,).toBe(false,);
});

test("loadWorldEvents clears rows and shows the generic error on a non-ok response", async () => {
  adminWorldEvents.worldEvents = [ROW,];
  adminWorldEvents.worldEventsTotal = 1;
  adminWorldEvents.worldEventsWorldId = "w-1";
  handler = async () => new Response("nope", { status: 500, },);

  await adminWorldEvents.loadWorldEvents();

  expect(adminWorldEvents.worldEventsError,).toBe(t("errors.loadFailed",),);
  expect(adminWorldEvents.worldEvents,).toEqual([],);
  expect(adminWorldEvents.worldEventsTotal,).toBe(0,);
  expect(adminWorldEvents.loadingWorldEvents,).toBe(false,);
});

test("pagination, search and clear update state and reload with the chosen filters", async () => {
  const paged = adminWorldEvents as unknown as { pageSize?: number };
  paged.pageSize = 50;
  try {
    adminWorldEvents.worldEventsTotal = 120;
    expect(adminWorldEvents.worldEventPages(),).toBe(3,);
    adminWorldEvents.worldEventsTotal = 0;
    expect(adminWorldEvents.worldEventPages(),).toBe(1,);

    adminWorldEvents.worldEventsWorldId = "w-1";
    adminWorldEvents.worldEventsType = "location:discovered";
    adminWorldEvents.worldEventsPage = 4;
    handler = async () => Response.json({ data: [], total: 0, page: 1, pageSize: 50, },);
    await adminWorldEvents.goWorldEventPage(2,);
    expect(adminWorldEvents.worldEventsPage,).toBe(2,);
    expect(calls.at(-1,)?.url,).toContain("page=2",);
    expect(calls.at(-1,)?.url,).toContain("event_type=location%3Adiscovered",);

    adminWorldEvents.worldEventsPage = 3;
    adminWorldEvents.searchWorldEvents();
    await adminWorldEvents.loadWorldEvents();
    expect(calls[1]?.url,).toContain("page=1",);
    expect(calls[1]?.url,).toContain("event_type=location%3Adiscovered",);
    expect(adminWorldEvents.worldEventsPage,).toBe(1,);

    adminWorldEvents.worldEventsPage = 3;
    adminWorldEvents.worldEventsType = "trade:route";
    adminWorldEvents.clearWorldEventFilters();
    await adminWorldEvents.loadWorldEvents();
    expect(adminWorldEvents.worldEventsType,).toBe("",);
    expect(adminWorldEvents.worldEventsPage,).toBe(1,);
    expect(calls[3]?.url,).toContain("page=1",);
    expect(calls[3]?.url,).not.toContain("event_type=",);
  } finally {
    delete paged.pageSize;
  }
});

test("formatWorldEventPayload pretty-prints JSON and keeps invalid payloads raw", () => {
  expect(adminWorldEvents.formatWorldEventPayload('{"a":1}',),).toBe('{\n  "a": 1\n}',);
  expect(adminWorldEvents.formatWorldEventPayload("not json",),).toBe("not json",);
});
