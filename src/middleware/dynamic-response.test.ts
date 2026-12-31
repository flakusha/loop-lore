// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the dynamic-response optimization policy.
 * Constructs Responses and asserts minify / validate / compress behavior.
 */

import { describe, expect, test, } from "bun:test";
import { brotliDecompressSync, gunzipSync, } from "node:zlib";
import type { DynamicResponseConfig, } from "../config/schema";
import type { Logger, } from "../logger";
import { DynamicResponsePolicy, MAX_DYNAMIC_BODY_BYTES, } from "./dynamic-response";

/**
 * @param overrides
 */
function makeConfig(overrides: Partial<DynamicResponseConfig> = {},): DynamicResponseConfig {
  return {
    enabled: true,
    minify: true,
    validate: true,
    compress: true,
    compressAlgorithm: "auto",
    compressThreshold: 512,
    maxBytes: 8 * 1024 * 1024,
    ...overrides,
  };
}

interface WarnCall {
  message: string | Record<string, unknown>;
}

/** */
function makeLogger(): { logger: Logger; warns: WarnCall[] } {
  const warns: WarnCall[] = [];
  const noop = (): void => {
    /* intentionally empty */
  };

  const logger = {
    debug: noop,
    info: noop,
    warn(message: string | Record<string, unknown>,) {
      warns.push({ message, },);
    },
    error: noop,
    child() {
      return logger;
    },
  } as unknown as Logger;

  return { logger, warns, };
}

/**
 * @param body
 */
function htmlResponse(body: string,): Response {
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", }, },);
}

/**
 * @param acceptEncoding
 */
function req(acceptEncoding = "",): Request {
  const headers = new Headers();
  if (acceptEncoding) { headers.set("accept-encoding", acceptEncoding,); }
  return new Request("http://localhost/dynamic/test", { headers, },);
}

describe("DynamicResponsePolicy — minify", () => {
  test("strips whitespace and comments from HTML", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ compress: false, },), logger,);
    const body = `<div>\n  <!-- comment -->\n   <span>hi</span>\n</div>`;
    const result = await policy.apply({ request: req(), response: htmlResponse(body,), },);
    const out = await result.text();
    expect(out,).not.toContain("<!-- comment -->",);
    expect(out.length,).toBeLessThan(body.length,);
    expect(out,).toContain("<span>hi</span>",);
  });

  test("passthrough when disabled", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ enabled: false, },), logger,);
    const body = `<div>   spaced   </div>`;
    const result = await policy.apply({ request: req(), response: htmlResponse(body,), },);
    expect(await result.text(),).toBe(body,);
  });

  test("ignores non-allowlisted content types", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig(), logger,);
    const res = new Response("binary", { headers: { "Content-Type": "image/png", }, },);
    const result = await policy.apply({ request: req("br",), response: res, },);
    expect(result.headers.has("Content-Encoding",),).toBe(false,);
  });
});

describe("DynamicResponsePolicy — validate", () => {
  test("logs warning and serves original on invalid JS", async () => {
    const { logger, warns, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ compress: false, },), logger,);
    const broken = `const x = (`;
    const res = new Response(broken, { headers: { "Content-Type": "application/javascript", }, },);
    const result = await policy.apply({ request: req(), response: res, },);
    expect(await result.text(),).toBe(broken,);
    expect(warns.length,).toBe(1,);
  });

  test("validate-only mode preserves original body but still parses", async () => {
    const { logger, warns, } = makeLogger();
    const policy = new DynamicResponsePolicy(
      makeConfig({ minify: false, validate: true, compress: false, },),
      logger,
    );

    const body = `<div>  keep  spaces  </div>`;
    const result = await policy.apply({ request: req(), response: htmlResponse(body,), },);
    expect(await result.text(),).toBe(body,);
    expect(warns.length,).toBe(0,);
  });
});

describe("DynamicResponsePolicy — compress", () => {
  const big = `<div>${"x".repeat(2000,)}</div>`;

  test("gzip when client accepts gzip only", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, },), logger,);
    const result = await policy.apply({ request: req("gzip",), response: htmlResponse(big,), },);
    expect(result.headers.get("Content-Encoding",),).toBe("gzip",);
    expect(result.headers.get("Vary",),).toContain("Accept-Encoding",);
    const buf = Buffer.from(await result.arrayBuffer(),);
    expect(gunzipSync(buf,).toString("utf8",),).toBe(big,);
  });

  test("prefers br under auto when client accepts br", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, },), logger,);
    const result = await policy.apply({ request: req("gzip, br",), response: htmlResponse(big,), },);
    expect(result.headers.get("Content-Encoding",),).toBe("br",);
    const buf = Buffer.from(await result.arrayBuffer(),);
    expect(brotliDecompressSync(buf,).toString("utf8",),).toBe(big,);
  });

  test("skips compression below threshold", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, },), logger,);
    const result = await policy.apply({ request: req("br",), response: htmlResponse("<p>tiny</p>",), },);
    expect(result.headers.has("Content-Encoding",),).toBe(false,);
  });

  test("skips when client advertises no supported encoding", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, },), logger,);
    const result = await policy.apply({ request: req("identity",), response: htmlResponse(big,), },);
    expect(result.headers.has("Content-Encoding",),).toBe(false,);
  });

  test("refuses a declared body over the cap without reading it", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, },), logger,);
    const res = new Response("<div>small</div>", {
      headers: { "Content-Type": "text/html", "Content-Length": String(MAX_DYNAMIC_BODY_BYTES + 1,), },
    },);

    const result = await policy.apply({ request: req("br",), response: res, },);
    expect(result,).toBe(res,);
  });

  test("serves an oversized chunked body unchanged", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, },), logger,);
    const body = "x".repeat(MAX_DYNAMIC_BODY_BYTES + 1,);
    const result = await policy.apply({ request: req("br",), response: htmlResponse(body,), },);

    expect(result.headers.has("Content-Encoding",),).toBe(false,);
    expect(await result.text(),).toBe(body,);
  });

  test("does not double-encode an already-encoded response", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig(), logger,);
    const res = new Response(big, {
      headers: { "Content-Type": "text/html", "Content-Encoding": "gzip", },
    },);

    const result = await policy.apply({ request: req("br",), response: res, },);
    expect(result.headers.get("Content-Encoding",),).toBe("gzip",);
  });
});

describe("DynamicResponsePolicy — maxBytes", () => {
  test("a declared Content-Length over the cap is served unmodified and uncompressed", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ maxBytes: 1024, },), logger,);
    const body = `<div>${"x".repeat(4096,)}</div>`;
    const res = new Response(body, {
      headers: { "Content-Type": "text/html", "Content-Length": String(body.length,), },
    },);

    const result = await policy.apply({ request: req("br",), response: res, },);
    expect(result.headers.has("Content-Encoding",),).toBe(false,);
    expect(await result.text(),).toBe(body,);
  });

  test("an oversized body with no declared length is served unmodified and uncompressed", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ maxBytes: 1024, },), logger,);
    // Minification would strip the whitespace below — the body must survive
    // byte-for-byte, so the policy skipped the whole optimization pass.
    const body = `<div>\n  ${"x".repeat(4096,)}\n</div>`;
    const res = new Response(body, { headers: { "Content-Type": "text/html", }, },);

    const result = await policy.apply({ request: req("br",), response: res, },);
    expect(result.headers.has("Content-Encoding",),).toBe(false,);
    expect(await result.text(),).toBe(body,);
  });

  test("stops buffering at the cap on a chunked stream and streams the rest", async () => {
    const { logger, } = makeLogger();

    const policy = new DynamicResponsePolicy(makeConfig({ maxBytes: 1024, },), logger,);
    const parts = ["a".repeat(2048,), "b".repeat(2048,), "c".repeat(2048,),];

    let pulls = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller,) {
        const part = parts[pulls];

        if (part === undefined) {
          controller.close();
          return;
        }

        pulls += 1;
        controller.enqueue(new TextEncoder().encode(part,),);
      },
    }, { highWaterMark: 0, },);

    const res = new Response(stream, { headers: { "Content-Type": "text/html", }, },);

    const result = await policy.apply({ request: req("br",), response: res, },);

    expect(result.headers.has("Content-Encoding",),).toBe(false,);
    expect(pulls,).toBeLessThan(parts.length,);
    expect(await result.text(),).toBe(parts.join("",),);
  });

  test("a body under the cap is still compressed", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, maxBytes: 1024 * 1024, },), logger,);
    const body = `<div>${"x".repeat(4096,)}</div>`;
    const res = new Response(body, { headers: { "Content-Type": "text/html", }, },);

    const result = await policy.apply({ request: req("gzip",), response: res, },);
    expect(result.headers.get("Content-Encoding",),).toBe("gzip",);
    expect(gunzipSync(Buffer.from(await result.arrayBuffer(),),).toString("utf8",),).toBe(body,);
  });
});

describe("DynamicResponsePolicy — ETag", () => {
  const upstream = `"upstream"`;

  test("gzip and identity representations of the same body carry different ETags", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ minify: false, validate: false, },), logger,);
    const body = `<div>${"x".repeat(2000,)}</div>`;
    const headers = { "Content-Type": "text/html; charset=utf-8", "ETag": upstream, };

    const identity = await policy.apply({
      request: req(),
      response: new Response(body, { headers, },),
    },);

    const gzipped = await policy.apply({
      request: req("gzip",),
      response: new Response(body, { headers, },),
    },);

    expect(identity.headers.get("ETag",),).toBe(upstream,);
    expect(gzipped.headers.get("ETag",),).not.toBe(upstream,);
    expect(gzipped.headers.get("ETag",),).not.toBe(identity.headers.get("ETag",),);
    expect(gzipped.headers.get("Vary",),).toContain("Accept-Encoding",);
  });

  test("minified output gets a new ETag; a byte-for-byte passthrough keeps its upstream ETag", async () => {
    const { logger, } = makeLogger();
    const policy = new DynamicResponsePolicy(makeConfig({ compress: false, },), logger,);
    const body = `<div>\n  <!-- comment -->\n  <span>hi</span>\n</div>`;
    const headers = { "Content-Type": "text/html; charset=utf-8", "ETag": upstream, };

    const minified = await policy.apply({
      request: req(),
      response: new Response(body, { headers, },),
    },);

    const passthrough = await policy.apply({
      request: req("gzip",),
      response: new Response(body, {
        headers: { "Content-Type": "image/png", "ETag": upstream, },
      },),
    },);

    expect(await minified.text(),).not.toBe(body,);
    expect(minified.headers.get("ETag",),).not.toBe(upstream,);
    expect(passthrough.headers.get("ETag",),).toBe(upstream,);
    expect(await passthrough.text(),).toBe(body,);
  });
});

describe("DynamicResponsePolicy — statusText preservation", () => {
  test("rewrap preserves statusText (transformed path)", async () => {
    const { logger, } = makeLogger();

    const policy = new DynamicResponsePolicy(makeConfig({ compress: false, },), logger,);
    const body = `<div>\n  <span>hi</span>\n</div>`;

    const response = new Response(body, {
      status: 404,
      statusText: "Not Found",
      headers: { "Content-Type": "text/html; charset=utf-8", },
    },);

    const out = await policy.apply({ request: req(), response, },);

    expect(out.status,).toBe(404,);
    expect(out.statusText,).toBe("Not Found",);
  });
});

describe("DynamicResponsePolicy — Accept-Encoding wildcard", () => {
  test("Accept-Encoding * enables compression; *;q=0 disables it", async () => {
    const { logger, } = makeLogger();

    const policy = new DynamicResponsePolicy(makeConfig({ compress: true, },), logger,);

    const star = await policy.apply({
      request: req("*",),
      response: htmlResponse("x".repeat(2048,),),
    },);

    expect(star.headers.get("content-encoding",),).toBe("br",);

    const refused = await policy.apply({
      request: req("*;q=0",),
      response: htmlResponse("x".repeat(2048,),),
    },);

    expect(refused.headers.get("content-encoding",),).toBeNull();
  });
});
