// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for every planning-ivss-api export (stubbed safeFetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import * as api from "./planning-ivss-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
let failStatus: number | undefined;

/** Stub a successful bare payload while recording calls. */
function stub(payload: unknown,): void {
  calls.length = 0;
  failStatus = undefined;
  api.setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: payload, status: 200, headers: new Headers(), },) as Promise<
        FetchResult<T>
      >;
    },
  );
}

/** Stub a refused response with `status`. */
function refused(status: number,): void {
  calls.length = 0;
  failStatus = status;
  api.setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: false, status, error: new Error(`HTTP ${status}`,), },) as Promise<FetchResult<T>>;
    },
  );
}

afterEach(() => {
  api.setFetch(safeFetch,);
  void failStatus;
},);

describe("planning-ivss-api plans", () => {
  it("listPlans / getPlan / listPlanLinks hit /api/v1/plans routes", async () => {
    stub([{ id: "p1", title: "One", state: "open", },],);
    expect(await api.listPlans("tok",),).toEqual({ ok: true, data: [{ id: "p1", title: "One", state: "open", },], },);
    expect(calls[0]?.url,).toContain("/api/v1/plans",);
    expect(calls[0]?.options.method,).toBe("GET",);

    stub({ id: "p1", title: "One", },);
    expect(await api.getPlan({ id: "p 1", sessionToken: "tok", },),).toEqual({
      ok: true,
      data: { id: "p1", title: "One", },
    },);

    expect(calls[0]?.url,).toContain("/api/v1/plans/p%201",);

    stub([{ from_id: "p1", to_id: "p2", relation: "blocks", created_at: "2026-01-01", },],);
    const links = await api.listPlanLinks({ id: "p1", },);
    expect(links.ok,).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/plans/p1/links",);
  });

  it("refused plans surface ok:false with status", async () => {
    refused(404,);
    const result = await api.getPlan({ id: "nope", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.status,).toBe(404,); }
  });
});

describe("planning-ivss-api ivss", () => {
  it("listScenarios / getScenario hit /api/v1/ivss/scenarios routes", async () => {
    stub([{ id: "s1", title: "Demo", status: "draft", },],);
    expect(await api.listScenarios("tok",),).toEqual({
      ok: true,
      data: [{ id: "s1", title: "Demo", status: "draft", },],
    },);

    expect(calls[0]?.url,).toContain("/api/v1/ivss/scenarios",);

    stub({ id: "s1", scenes: [], },);
    expect(await api.getScenario({ id: "s1", },),).toEqual({ ok: true, data: { id: "s1", scenes: [], }, },);
    expect(calls[0]?.url,).toContain("/api/v1/ivss/scenarios/s1",);
    expect(calls[0]?.options.method,).toBe("GET",);
  });
});
