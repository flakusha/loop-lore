// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { AGE_GATE_CONSENT_LINE, getAgeGateStatus, resetAgeGateCache, } from "./age-consent";
import { setFetch, } from "./api";

const realFetch = safeFetch;

function ok<T,>(data: T,): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), },);
}

beforeEach(() => {
  resetAgeGateCache();
},);

afterEach(() => {
  resetAgeGateCache();
  setFetch(realFetch,);
},);

describe("age-consent", () => {
  it("mirrors the localized ageGate.intro copy", () => {
    expect(AGE_GATE_CONSENT_LINE,).toBe(
      "To use this service, you must confirm you are old enough.",
    );
  });

  it("fetches status once per session token and caches successful responses", async () => {
    const urls: string[] = [];
    setFetch(<T,>(url: string | URL | Request,): Promise<FetchResult<T>> => {
      urls.push(String(url,),);
      return ok({ isEnabled: true, hasPassed: true, minimumAge: 18, } as T,);
    },);

    const first = await getAgeGateStatus("tok-cache",);
    const second = await getAgeGateStatus("tok-cache",);

    expect(first,).toEqual({ isEnabled: true, hasPassed: true, minimumAge: 18, },);
    expect(second,).toBe(first,);
    expect(urls.length,).toBe(1,);
    expect(urls[0],).toContain("/api/v1/age-gate/status",);
  });

  it("does not cache failed statuses and fails open", async () => {
    let calls = 0;
    setFetch(<T,>(
      _url: string | URL | Request,
      _options?: SafeFetchOptions,
    ): Promise<FetchResult<T>> => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          ok: false,
          status: 500,
          error: "down",
        } as unknown as FetchResult<T>,);
      }

      return ok({ isEnabled: true, hasPassed: false, } as T,);
    },);

    expect(await getAgeGateStatus("tok-failopen",),).toBeNull();
    expect(await getAgeGateStatus("tok-failopen",),).toEqual({
      isEnabled: true,
      hasPassed: false,
    },);

    expect(calls,).toBe(2,);
  });
});
