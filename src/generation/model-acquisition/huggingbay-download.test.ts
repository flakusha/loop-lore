// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  isAllowedHuggingBayHost,
  openHuggingBaySignedDownload,
} from "./huggingbay-download";

interface FetchCall {
  url: string;
  method: string;
  headers: Headers;
}

function makeFetch(
  calls: FetchCall[],
  handler: (url: string, init?: RequestInit,) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit,) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase(), headers: new Headers(init?.headers,), },);
    return await handler(url, init,);
  }) as unknown as typeof fetch;
}

const API = "https://huggingbay.xyz";
const DOWNLOAD_URL = `${API}/api/downloads/art-1/model.safetensors`;
const SIGNED_URL = "https://cdn.example-storage.test/signed/model.safetensors?sig=abc";

describe("isAllowedHuggingBayHost", () => {
  it("accepts the API host and subdomains, rejects lookalikes", () => {
    expect(isAllowedHuggingBayHost("huggingbay.xyz",),).toBe(true,);
    expect(isAllowedHuggingBayHost("API.HUGGINGBAY.XYZ",),).toBe(true,);
    expect(isAllowedHuggingBayHost("a.huggingbay.xyz",),).toBe(true,);
    expect(isAllowedHuggingBayHost("nothuggingbay.xyz",),).toBe(false,);
    expect(isAllowedHuggingBayHost("huggingbay.xyz.evil.test",),).toBe(false,);
  });
});

describe("openHuggingBaySignedDownload", () => {
  it("refuses a non-Hugging Bay download host", async () => {
    const result = await openHuggingBaySignedDownload("https://evil.test/api/downloads/art-1/model", {},);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("refusing non-Hugging Bay download host",); }
  });

  it("follows the 302 to the signed CDN and reports completion after verification", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = makeFetch(calls, (url,) => {
      if (url === DOWNLOAD_URL) {
        return new Response(null, {
          status: 302,
          headers: { location: SIGNED_URL, "x-hugging-bay-completion-token": "tok-1", },
        },);
      }

      if (url === SIGNED_URL) { return new Response("weights",); }
      return new Response("{}", { status: 200, },);
    },);

    const opened = await openHuggingBaySignedDownload(DOWNLOAD_URL, { token: "hb_secret", fetchImpl, },);
    expect(opened.ok,).toBe(true,);
    if (!opened.ok) { return; }
    expect(await opened.opened.response.text(),).toBe("weights",);
    expect(calls[0]!.headers.get("authorization",),).toBe("Bearer hb_secret",);
    expect(calls[1]!.url,).toBe(SIGNED_URL,);
    expect(calls[1]!.headers.has("authorization",),).toBe(false,);

    await opened.opened.onVerified?.();
    expect(calls[2]!.url,).toBe(`${API}/api/download-completions/art-1/model.safetensors`,);
    expect(calls[2]!.method,).toBe("POST",);
    expect(calls[2]!.headers.get("x-hugging-bay-completion-token",),).toBe("tok-1",);
  });

  it("refreshes a signed URL once on 403", async () => {
    const calls: FetchCall[] = [];
    const REFRESH_URL = "https://cdn.example-storage.test/signed/model.safetensors?sig=refresh";
    const fetchImpl = makeFetch(calls, (url,) => {
      if (url === DOWNLOAD_URL) {
        const location = calls.filter((c,) => c.url === DOWNLOAD_URL).length === 2 ? REFRESH_URL : SIGNED_URL;
        return new Response(null, { status: 302, headers: { location, }, },);
      }

      if (url === SIGNED_URL) { return new Response(null, { status: 403, },); }
      if (url === REFRESH_URL) { return new Response("fresh",); }
      return new Response("{}", { status: 200, },);
    },);

    const opened = await openHuggingBaySignedDownload(DOWNLOAD_URL, { fetchImpl, },);
    expect(opened.ok,).toBe(true,);
    if (!opened.ok) { return; }
    expect(await opened.opened.response.text(),).toBe("fresh",);
    expect(calls.length,).toBe(4,);
  });
});
