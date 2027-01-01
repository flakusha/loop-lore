// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the conditional JSON response helper (weak ETag + 304 handling).
 */
import { describe, expect, test, } from "bun:test";
import { conditionalJsonResponse, isNotModified, weakEtag, } from "./conditional-response";

const CACHE_CONTROL = "private, max-age=300";
const ETAG_FORMAT = /^W\/"[0-9a-f]{32}"$/;

/** Build a GET request, optionally carrying an If-None-Match header. */
function makeRequest(ifNoneMatch?: string,): Request {
  const init: RequestInit = ifNoneMatch === undefined
    ? {}
    : { headers: { "if-none-match": ifNoneMatch, }, };

  return new Request("http://localhost/api/test", init,);
}

describe("weakEtag", () => {
  test("matches the weak 32-hex-char format", () => {
    expect(weakEtag("hello",),).toMatch(ETAG_FORMAT,);
    expect(weakEtag("",),).toMatch(ETAG_FORMAT,);
  });

  test("is stable for the same input", () => {
    expect(weakEtag("same body",),).toBe(weakEtag("same body",),);
  });

  test("differs for different inputs", () => {
    expect(weakEtag("body a",),).not.toBe(weakEtag("body b",),);
  });
});

describe("isNotModified", () => {
  const etag = weakEtag("payload",);

  test("is false without an If-None-Match header", () => {
    expect(isNotModified(makeRequest(), etag,),).toBe(false,);
  });

  test("is true on an exact match", () => {
    expect(isNotModified(makeRequest(etag,), etag,),).toBe(true,);
  });

  test("is true on star", () => {
    expect(isNotModified(makeRequest("*",), etag,),).toBe(true,);
    expect(isNotModified(makeRequest(" * ",), etag,),).toBe(true,);
  });

  test("is true when the etag appears in a comma list", () => {
    const other = `W/"00000000000000000000000000000000"`;
    expect(isNotModified(makeRequest(`${other}, ${etag}`,), etag,),).toBe(true,);
    expect(isNotModified(makeRequest(`${etag}, ${other}`,), etag,),).toBe(true,);
  });

  test("is false on mismatch", () => {
    expect(isNotModified(makeRequest(`W/"11111111111111111111111111111111"`,), etag,),).toBe(false,);
  });
});

describe("conditionalJsonResponse", () => {
  const payload = { maxUploadBytes: 1024, maxAttachmentsPerMessage: 4, };

  test("serves 200 with ETag, Cache-Control and Vary headers", async () => {
    const res = conditionalJsonResponse(makeRequest(), payload, {
      cacheControl: CACHE_CONTROL,
      vary: ["Accept", "Accept-Encoding",],
    },);

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toBe("application/json",);
    expect(res.headers.get("etag",),).toBe(weakEtag(JSON.stringify(payload,),),);
    expect(res.headers.get("cache-control",),).toBe(CACHE_CONTROL,);
    expect(res.headers.get("vary",),).toBe("Accept, Accept-Encoding",);
    expect(await res.json(),).toEqual(payload,);
  });

  test("omits Vary when not provided", () => {
    const res = conditionalJsonResponse(makeRequest(), payload, { cacheControl: CACHE_CONTROL, },);
    expect(res.headers.get("vary",),).toBeNull();
  });

  test("serves bodiless 304 on exact If-None-Match, echoing cache headers", async () => {
    const etag = weakEtag(JSON.stringify(payload,),);
    const res = conditionalJsonResponse(makeRequest(etag,), payload, {
      cacheControl: CACHE_CONTROL,
      vary: ["Accept",],
    },);

    expect(res.status,).toBe(304,);
    expect(res.headers.get("etag",),).toBe(etag,);
    expect(res.headers.get("cache-control",),).toBe(CACHE_CONTROL,);
    expect(res.headers.get("vary",),).toBe("Accept",);
    expect(await res.text(),).toBe("",);
  });

  test("serves 304 on star and on a list containing the etag", () => {
    const etag = weakEtag(JSON.stringify(payload,),);
    const opts = { cacheControl: CACHE_CONTROL, };
    expect(conditionalJsonResponse(makeRequest("*",), payload, opts,).status,).toBe(304,);
    const listed = `W/"22222222222222222222222222222222", ${etag}`;
    expect(conditionalJsonResponse(makeRequest(listed,), payload, opts,).status,).toBe(304,);
  });

  test("serves 200 on etag mismatch", async () => {
    const res = conditionalJsonResponse(makeRequest(`W/"33333333333333333333333333333333"`,), payload, {
      cacheControl: CACHE_CONTROL,
    },);

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toEqual(payload,);
  });

  test("serializes an undefined body as null instead of crashing", async () => {
    const res = conditionalJsonResponse(makeRequest(), undefined, { cacheControl: CACHE_CONTROL, },);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toBe("null",);
    expect(res.headers.get("etag",),).toBe(weakEtag("null",),);
  });
});
