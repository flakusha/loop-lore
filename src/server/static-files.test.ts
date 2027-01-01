// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/server/static-files.test.ts — Static file serving: docs handler, public
// handler, ETag/304 negotiation, compressed variants, cache headers, and
// path-traversal guards.
//
// static-files.ts resolves its asset roots per request through
// resolveAssetRoots(), so the tests redirect them to temp fixtures with
// LOOP_LORE_ASSET_OUTPUT_DIR (public = <base>/public, docs = <base>/docs).
// That env var is process-global, so the suite is gated to the isolated gate.

import { afterAll, beforeEach, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import { describeOrSkip, } from "../test-utils/isolate-only";

const ASSET_BASE = mkdtempSync(join(tmpdir(), "ll-sf-",),);
const DOCS_PATH = join(ASSET_BASE, "docs",);
const PUBLIC_DIR = join(ASSET_BASE, "public",);

interface Fixtures {
  docs: string;
  public: string;
}

const FIXTURES: Fixtures = { docs: DOCS_PATH, public: PUBLIC_DIR, };

function getFixtures(): Fixtures {
  return FIXTURES;
}

const { buildCacheControl, createNonApiHandler, handleDocsRequest, resolvePublicFilePath, } = await import(
  "./static-files"
);

const { resolveHashedVariant, } = await import("./static-hashed-assets");

function resetFixtures(): void {
  const fx = getFixtures();
  for (const dir of [fx.docs, fx.public,]) {
    rmSync(dir, { recursive: true, force: true, },);
    mkdirSync(dir, { recursive: true, },);
  }
}

const ORIGINAL_ASSET_OUTPUT_DIR = process.env.LOOP_LORE_ASSET_OUTPUT_DIR;

beforeEach(() => {
  process.env.LOOP_LORE_ASSET_OUTPUT_DIR = ASSET_BASE;
  resetFixtures();
},);

afterAll(() => {
  if (ORIGINAL_ASSET_OUTPUT_DIR === undefined) { delete process.env.LOOP_LORE_ASSET_OUTPUT_DIR; }
  else { process.env.LOOP_LORE_ASSET_OUTPUT_DIR = ORIGINAL_ASSET_OUTPUT_DIR; }

  rmSync(ASSET_BASE, { recursive: true, force: true, },);
},);

function docsRequest(pathname: string, init?: RequestInit,): [URL, Request,] {
  return [new URL(`http://localhost${pathname}`,), new Request(`http://localhost${pathname}`, init,),];
}

function writeFixture(root: string, rel: string, content: string,): void {
  const full = join(root, rel,);
  mkdirSync(dirname(full,), { recursive: true, },);
  writeFileSync(full, content,);
}

describeOrSkip("handleDocsRequest", () => {
  test("returns null when the resolved config disables docs", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>guide</html>",);
    const [url, request,] = docsRequest("/docs/guide/",);
    expect(handleDocsRequest(url, request, { enabled: false, },),).toBeNull();
  });

  test("ignores DOCS_ENABLED and gates only on the resolved config", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>guide</html>",);
    const original = process.env.DOCS_ENABLED;
    try {
      // The env var says "off" but the resolved config says "on": the
      // resolved config wins, so the docs are still served.
      process.env.DOCS_ENABLED = "false";
      const [url, request,] = docsRequest("/docs/guide/",);
      const res = handleDocsRequest(url, request, { enabled: true, },);
      expect(res?.status,).toBe(200,);

      // And the mirror case: the env var says "on" but the resolved config
      // says "off", so the request is refused.
      process.env.DOCS_ENABLED = "true";
      expect(handleDocsRequest(url, request, { enabled: false, },),).toBeNull();
    } finally {
      if (original === undefined) { delete process.env.DOCS_ENABLED; }
      else { process.env.DOCS_ENABLED = original; }
    }
  });

  test("redirects /docs to /docs/", () => {
    const [url, request,] = docsRequest("/docs",);
    const res = handleDocsRequest(url, request, {},);
    expect(res?.status,).toBe(302,);
    expect(res?.headers.get("location",),).toBe("/docs/",);
  });

  test("returns null for non-docs paths", () => {
    const [url, request,] = docsRequest("/api/chat",);
    expect(handleDocsRequest(url, request, {},),).toBeNull();
  });

  test("404s when the section is not in docs.public", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>guide</html>",);
    const [url, request,] = docsRequest("/docs/guide/",);
    const res = handleDocsRequest(url, request, { public: ["other",], },);
    expect(res?.status,).toBe(404,);
  });

  test("serves a section index", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<!DOCTYPE html><html>Guide Body</html>",);
    const [url, request,] = docsRequest("/docs/guide/",);
    const res = handleDocsRequest(url, request, {},);
    expect(res?.status,).toBe(200,);
    expect(res?.headers.get("content-type",),).toBe("text/html",);
    expect(await res?.text(),).toContain("Guide Body",);
  });

  test("serves a whitelisted section page when docs.public matches", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/page.html", "<html>Guide Page</html>",);
    const [url, request,] = docsRequest("/docs/guide/page",);
    const res = handleDocsRequest(url, request, { public: ["guide",], },);
    expect(res?.status,).toBe(200,);
    expect(await res?.text(),).toContain("Guide Page",);
  });

  test("404s a section outside docs.public", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "other/page.html", "<html>Other</html>",);
    const [url, request,] = docsRequest("/docs/other/page",);
    const res = handleDocsRequest(url, request, { public: ["guide",], },);
    expect(res?.status,).toBe(404,);
  });

  test("serves the root index when 'index' is in docs.public", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "index.html", "<html>Docs Root</html>",);
    const [url, request,] = docsRequest("/docs/",);
    const res = handleDocsRequest(url, request, { public: ["index",], },);
    expect(res?.status,).toBe(200,);
    expect(await res?.text(),).toContain("Docs Root",);
  });

  test("404s a slash-less existing subdirectory instead of throwing", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>guide</html>",);
    const [url, request,] = docsRequest("/docs/guide",);
    const res = handleDocsRequest(url, request, {},);
    expect(res?.status,).toBe(404,);
  });

  test("404s a slash-less existing subdirectory instead of throwing", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>guide</html>",);
    const [url, request,] = docsRequest("/docs/guide",);
    const res = handleDocsRequest(url, request, {},);
    expect(res?.status,).toBe(404,);
  });

  test("serves the docs root index for /docs/", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "index.html", "<html>Docs Root</html>",);
    const [url, request,] = docsRequest("/docs/",);
    const res = handleDocsRequest(url, request, {},);
    expect(res?.status,).toBe(200,);
    expect(await res?.text(),).toContain("Docs Root",);
  });

  test("appends .html when the bare path does not exist", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/page.html", "<html>Page</html>",);
    const [url, request,] = docsRequest("/docs/guide/page",);
    const res = handleDocsRequest(url, request, {},);
    expect(res?.status,).toBe(200,);
    expect(await res?.text(),).toContain("Page",);
  });

  test("404s for a missing document", () => {
    const [url, request,] = docsRequest("/docs/guide/nope.html",);
    const res = handleDocsRequest(url, request, {},);
    expect(res?.status,).toBe(404,);
  });

  test("blocks path traversal outside the docs root", () => {
    // A real URL parser collapses ".." segments before the handler sees them,
    // so the guard is exercised with a stub URL whose pathname still carries
    // the dot segments (defense-in-depth path).
    const url = { pathname: "/docs/../../secret.txt", } as URL;
    const res = handleDocsRequest(url, new Request("http://localhost/docs/../../secret.txt",), {},);
    expect(res?.status,).toBe(404,);
  });

  test("blocks ENCODED traversal outside the docs root (pathname stays percent-encoded)", () => {
    for (
      const pathname of [
        "/docs/%2e%2e%2fsecret.txt",
        "/docs/..%2fsecret.txt",
        "/docs/%2e%2e/secret.txt",
        "/docs/guide/%2e%2e%2f%2e%2e%2fsecret.txt",
        "/docs/..%5csecret.txt",
      ]
    ) {
      const url = { pathname, } as URL;
      const res = handleDocsRequest(url, new Request(`http://localhost${pathname}`,), {},);
      expect(res?.status, `encoded pathname ${pathname}`,).toBe(404,);
    }
  });

  test("encoded dot-dot segments never alias an in-root document", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>Guide</html>",);
    const url = { pathname: "/docs/%2e%2e%2fguide%2findex.html", } as URL;
    const res = handleDocsRequest(url, new Request("http://localhost/docs/%2e%2e%2fguide%2findex.html",), {},);
    expect(res?.status,).toBe(404,);
  });

  test("returns 304 when If-None-Match matches the ETag", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>Guide</html>",);
    const first = handleDocsRequest(...docsRequest("/docs/guide/",), {},);
    const etag = first?.headers.get("etag",);
    expect(etag,).toBeTruthy();
    const second = handleDocsRequest(
      ...docsRequest("/docs/guide/", { headers: { "if-none-match": etag as string, }, },),
      {},
    );

    expect(second?.status,).toBe(304,);
    expect(second?.headers.get("content-length",),).toBe("0",);
  });

  test("returns 304 for If-None-Match: *", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>Guide</html>",);
    const res = handleDocsRequest(...docsRequest("/docs/guide/", { headers: { "if-none-match": "*", }, },), {},);
    expect(res?.status,).toBe(304,);
  });

  test("matches an ETag inside a comma-separated If-None-Match list", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>Guide</html>",);
    const first = handleDocsRequest(...docsRequest("/docs/guide/",), {},);
    const etag = first?.headers.get("etag",);
    const res = handleDocsRequest(
      ...docsRequest("/docs/guide/", { headers: { "if-none-match": `other, ${etag}`, }, },),
      {},
    );

    expect(res?.status,).toBe(304,);
  });

  test("serves a .br variant with Content-Encoding and Vary when accepted", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>Guide</html>",);
    writeFixture(fx.docs, "guide/index.html.br", "br-bytes",);
    const res = handleDocsRequest(...docsRequest("/docs/guide/", { headers: { "accept-encoding": "br", }, },), {},);
    expect(res?.status,).toBe(200,);
    expect(res?.headers.get("content-encoding",),).toBe("br",);
    expect(res?.headers.get("vary",),).toBe("Accept-Encoding",);
    expect(await res?.text(),).toBe("br-bytes",);
  });

  test("keeps Vary: Accept-Encoding when a refused request serves identity", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>Guide</html>",);
    writeFixture(fx.docs, "guide/index.html.br", "br-bytes",);
    const res = handleDocsRequest(
      ...docsRequest("/docs/guide/", { headers: { "accept-encoding": "br;q=0", }, },),
      {},
    );

    expect(res?.status,).toBe(200,);
    expect(res?.headers.get("content-encoding",),).toBeNull();
    expect(res?.headers.get("vary",),).toBe("Accept-Encoding",);
  });

  test("sets immutable cache control for hashed assets and max-age otherwise", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "app-3c4f5a2b.js", "hashed",);
    writeFixture(fx.docs, "app.js", "plain",);
    const hashed = handleDocsRequest(...docsRequest("/docs/app-3c4f5a2b.js",), {},);
    expect(hashed?.headers.get("cache-control",),).toBe("public, max-age=31536000, immutable",);
    const plain = handleDocsRequest(...docsRequest("/docs/app.js",), {},);
    expect(plain?.headers.get("cache-control",),).toBe("public, max-age=60",);
  });

  test("resolves content types for css, svg, and unknown extensions", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "style.css", "body{}",);
    writeFixture(fx.docs, "icon.svg", "<svg/>",);
    writeFixture(fx.docs, "data.bin", "\u0000\u0001",);
    expect(handleDocsRequest(...docsRequest("/docs/style.css",), {},)?.headers.get("content-type",),).toBe("text/css",);
    expect(handleDocsRequest(...docsRequest("/docs/icon.svg",), {},)?.headers.get("content-type",),).toBe(
      "image/svg+xml",
    );

    expect(handleDocsRequest(...docsRequest("/docs/data.bin",), {},)?.headers.get("content-type",),).toBe(
      "text/plain",
    );
  });

  test("treats lowercase base32 hashes as immutable", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "app-abcdef12.js", "hashed",);
    const res = handleDocsRequest(...docsRequest("/docs/app-abcdef12.js",), {},);
    expect(res?.headers.get("cache-control",),).toBe("public, max-age=31536000, immutable",);
  });

  test("does not treat short hashes as immutable", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "app-abc123.js", "short-hash",);
    const res = handleDocsRequest(...docsRequest("/docs/app-abc123.js",), {},);
    expect(res?.headers.get("cache-control",),).toBe("public, max-age=60",);
  });

  test("treats real bun base32 hashes as immutable", () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "alpine-tx4kdwfm.js", "hashed",);
    const res = handleDocsRequest(...docsRequest("/docs/alpine-tx4kdwfm.js",), {},);
    expect(res?.headers.get("cache-control",),).toBe("public, max-age=31536000, immutable",);
  });

  test("streams identical bytes for binary content through Bun.file", async () => {
    const fx = getFixtures();
    const bytes = new Uint8Array([0, 1, 2, 255, 13, 10, 0,],);
    writeFileSync(join(fx.docs, "blob.bin",), bytes,);
    const res = handleDocsRequest(...docsRequest("/docs/blob.bin",), {},);
    expect(res?.status,).toBe(200,);
    expect(new Uint8Array(await res!.arrayBuffer(),),).toEqual(bytes,);
  });

  test("keeps the compressed variant ETag stable across a 304", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "guide/index.html", "<html>Guide</html>",);
    writeFixture(fx.docs, "guide/index.html.br", "br-bytes",);
    const first = handleDocsRequest(
      ...docsRequest("/docs/guide/", { headers: { "accept-encoding": "br", }, },),
      {},
    );

    expect(first?.headers.get("content-encoding",),).toBe("br",);
    expect(await first?.text(),).toBe("br-bytes",);
    const etag = first?.headers.get("etag",) as string;
    const second = handleDocsRequest(
      ...docsRequest("/docs/guide/", { headers: { "accept-encoding": "br", "if-none-match": etag, }, },),
      {},
    );

    expect(second?.status,).toBe(304,);
    expect(second?.headers.get("content-length",),).toBe("0",);
  });
},);

describeOrSkip("createNonApiHandler", () => {
  test("serves the index for /", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "index.html", "<!DOCTYPE html><html>Home</html>",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/",),);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("Home",);
  });

  test("404s for a missing file", async () => {
    const res = await createNonApiHandler({},)(new Request("http://localhost/nope.html",),);
    expect(res.status,).toBe(404,);
  });

  test("404s for a directory path (no EISDIR crash)", async () => {
    const fx = getFixtures();
    mkdirSync(join(fx.public, "subdir",), { recursive: true, },);
    const res = await createNonApiHandler({},)(new Request("http://localhost/subdir",),);
    expect(res.status,).toBe(404,);
  });

  test("resolves .html extension when the bare path is missing", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "page.html", "<html>Page</html>",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/page",),);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("Page",);
  });

  test("serves the content-hashed sibling when only it exists", async () => {
    // Views render from src/views and keep bare bundle names; the build emits
    // only hashed ones, so the bare request must resolve to the hashed file.
    const fx = getFixtures();
    writeFixture(fx.public, "alpine-init-tx4kdwfm.js", "hashed-bundle",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/alpine-init.js",),);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toBe("hashed-bundle",);
    expect(res.headers.get("cache-control",),).toBe("public, max-age=31536000, immutable",);
  });

  test("404s when the only candidate hash is too short", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "pages-abc123.js", "short-hash",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/pages.js",),);
    expect(res.status,).toBe(404,);
  });

  test("404s when an .html file does not contain valid HTML", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "bad.html", "this is not html",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/bad.html",),);
    expect(res.status,).toBe(404,);
  });

  test("redirects /views/*.html to /views/", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "views/foo.html", "<!DOCTYPE html><html>Foo</html>",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/views/foo.html",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("location",),).toBe("/views/",);
  });

  test("blocks path traversal outside the public dir", async () => {
    // URL parsing collapses ".." before the handler runs, so the request
    // lands inside the public dir and 404s on the missing file — the
    // observable contract (nothing outside the dir is served) holds.
    const res = await createNonApiHandler({},)(new Request("http://localhost/../secret",),);
    expect(res.status,).toBe(404,);
  });

  test("serves a gzip variant when accepted", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "app.js", "plain-js",);
    writeFixture(fx.public, "app.js.gz", "gz-bytes",);
    const res = await createNonApiHandler({},)(
      new Request("http://localhost/app.js", { headers: { "accept-encoding": "gzip", }, },),
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-encoding",),).toBe("gzip",);
    expect(await res.text(),).toBe("gz-bytes",);
  });

  test("returns 304 on matching If-None-Match", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "index.html", "<html>Home</html>",);
    const handler = createNonApiHandler({},);
    const first = await handler(new Request("http://localhost/",),);
    const etag = first.headers.get("etag",);
    const second = await handler(
      new Request("http://localhost/", { headers: { "if-none-match": etag as string, }, },),
    );

    expect(second.status,).toBe(304,);
  });

  test("serves a .htm file", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "page.htm", "<!DOCTYPE html><html>HTM</html>",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/page.htm",),);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("HTM",);
  });

  test("accepts a bare <html> tag without a doctype", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "bare.html", "<html><body>Bare</body></html>",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/bare.html",),);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("Bare",);
  });

  test("tolerates leading whitespace before the doctype", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "ws.html", "   \n  <!DOCTYPE html><html>WS</html>",);
    const res = await createNonApiHandler({},)(new Request("http://localhost/ws.html",),);
    expect(res.status,).toBe(200,);
  });

  test("prefers brotli over gzip when both variants exist", async () => {
    const fx = getFixtures();
    writeFixture(fx.public, "app.js", "plain-js",);
    writeFixture(fx.public, "app.js.br", "br-bytes",);
    writeFixture(fx.public, "app.js.gz", "gz-bytes",);
    const res = await createNonApiHandler({},)(
      new Request("http://localhost/app.js", { headers: { "accept-encoding": "gzip, br", }, },),
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-encoding",),).toBe("br",);
    expect(await res.text(),).toBe("br-bytes",);
  });
},);

describeOrSkip("createNonApiHandler - docs surface (route level)", () => {
  /**
   * Mount the non-API handler in a router so the request travels the real
   * HTTP path (routing, redirect, body).
   * @param docs - the resolved docs config
   * @returns the mounted app
   */
  function mountDocsApp(docs: { enabled?: boolean; public?: string[] },) {
    const handler = createNonApiHandler(docs,);
    return new Elysia().all("/*", ({ request, },) => handler(request,),);
  }

  test("redirects /docs to /docs/ when the config enables docs", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "index.html", "<html>Docs Root</html>",);
    const app = mountDocsApp({ enabled: true, },);

    const res = await app.handle(new Request("http://localhost/docs",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("location",),).toBe("/docs/",);
  });

  test("serves the docs index when the config enables docs", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "index.html", "<html>Docs Root</html>",);
    const app = mountDocsApp({ enabled: true, },);

    const res = await app.handle(new Request("http://localhost/docs/",),);
    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("Docs Root",);
  });

  test("does not serve the docs when the resolved config disables them", async () => {
    const fx = getFixtures();
    writeFixture(fx.docs, "index.html", "<html>Docs Root</html>",);
    const app = mountDocsApp({ enabled: false, },);

    const res = await app.handle(new Request("http://localhost/docs/",),);
    expect(res.status,).toBe(404,);
    expect(await res.text(),).not.toContain("Docs Root",);
  });

  test("does not redirect /docs when the resolved config disables docs", async () => {
    const app = mountDocsApp({ enabled: false, },);

    const res = await app.handle(new Request("http://localhost/docs",),);
    expect(res.status,).toBe(404,);
    expect(res.headers.get("location",),).toBeNull();
  });
},);

describeOrSkip("resolvePublicFilePath", () => {
  test("returns the exact file when it exists", () => {
    const fx = getFixtures();
    writeFixture(fx.public, "exact.txt", "x",);
    expect(resolvePublicFilePath(fx.public, "/exact.txt",),).toBe(join(fx.public, "exact.txt",),);
  });

  test("appends .html when the bare path does not exist", () => {
    const fx = getFixtures();
    writeFixture(fx.public, "page.html", "p",);
    expect(resolvePublicFilePath(fx.public, "/page",),).toBe(join(fx.public, "page.html",),);
  });

  test("falls back to the content-hashed sibling for a bare build-output name", () => {
    const fx = getFixtures();
    writeFixture(fx.public, "alpine-init-3c4f5a2b.js", "hashed",);
    expect(resolvePublicFilePath(fx.public, "/alpine-init.js",),).toBe(join(fx.public, "alpine-init-3c4f5a2b.js",),);
  });

  test("picks the newest hashed sibling regardless of readdirSync order", () => {
    const fx = getFixtures();
    writeFixture(fx.public, "alpine-init-aaaaaaaa.js", "old",);
    writeFixture(fx.public, "alpine-init-bbbbbbbb.js", "new",);
    // Give the entry readdirSync lists first the older mtime: the previous
    // first-match implementation would then serve the stale bundle.
    const variants = readdirSync(fx.public,).filter((entry,) => entry.startsWith("alpine-init-",));
    expect(variants.length,).toBe(2,);
    for (const [index, entry,] of variants.entries()) {
      const stamp = new Date(index === 0 ? 1_000_000 : 2_000_000,);
      utimesSync(join(fx.public, entry,), stamp, stamp,);
    }

    expect(resolveHashedVariant(join(fx.public, "alpine-init.js",),),).toBe(join(fx.public, variants[1] ?? "",),);
    expect(resolvePublicFilePath(fx.public, "/alpine-init.js",),).toBe(join(fx.public, variants[1] ?? "",),);
  });

  test("breaks equal-mtime ties by filename", () => {
    const fx = getFixtures();
    writeFixture(fx.public, "alpine-init-bbbbbbbb.js", "b",);
    writeFixture(fx.public, "alpine-init-aaaaaaaa.js", "a",);
    const stamp = new Date(1_500_000,);
    utimesSync(join(fx.public, "alpine-init-bbbbbbbb.js",), stamp, stamp,);
    utimesSync(join(fx.public, "alpine-init-aaaaaaaa.js",), stamp, stamp,);
    expect(resolvePublicFilePath(fx.public, "/alpine-init.js",),).toBe(
      join(fx.public, "alpine-init-aaaaaaaa.js",),
    );
  });

  test("returns null when nothing resolves", () => {
    const fx = getFixtures();
    expect(resolvePublicFilePath(fx.public, "/missing.js",),).toBeNull();
  });

  test("returns null for paths escaping the public root", () => {
    const fx = getFixtures();
    expect(resolvePublicFilePath(fx.public, "/../../etc/passwd",),).toBeNull();
  });

  test("never resolves the asset-copy manifest, wherever it is requested", () => {
    const fx = getFixtures();
    writeFixture(fx.public, ".asset-copy-manifest.json", "{}",);
    writeFixture(fx.public, ".well-known/.asset-copy-manifest.json", "{}",);
    expect(resolvePublicFilePath(fx.public, "/.asset-copy-manifest.json",),).toBeNull();
    expect(resolvePublicFilePath(fx.public, "/.well-known/.asset-copy-manifest.json",),).toBeNull();
  });

  test("still resolves other dotfiles like .well-known paths", () => {
    const fx = getFixtures();
    writeFixture(fx.public, ".well-known/security.txt", "Contact: mailto:sec@example.com",);
    expect(resolvePublicFilePath(fx.public, "/.well-known/security.txt",),).toBe(
      join(fx.public, ".well-known", "security.txt",),
    );
  });

  test("invalidates the hashed lookup when the directory changes", () => {
    const fx = getFixtures();
    writeFixture(fx.public, "alpine-init-aaaaaaaa.js", "old",);
    utimesSync(join(fx.public, "alpine-init-aaaaaaaa.js",), new Date(1_000_000,), new Date(1_000_000,),);
    expect(resolvePublicFilePath(fx.public, "/alpine-init.js",),).toBe(join(fx.public, "alpine-init-aaaaaaaa.js",),);

    // A new entry bumps the directory mtime, so the memoized scan must rebuild.
    writeFixture(fx.public, "alpine-init-bbbbbbbb.js", "new",);
    utimesSync(join(fx.public, "alpine-init-bbbbbbbb.js",), new Date(2_000_000,), new Date(2_000_000,),);
    expect(resolvePublicFilePath(fx.public, "/alpine-init.js",),).toBe(join(fx.public, "alpine-init-bbbbbbbb.js",),);
    // And the cached result stays stable on the next request.
    expect(resolvePublicFilePath(fx.public, "/alpine-init.js",),).toBe(join(fx.public, "alpine-init-bbbbbbbb.js",),);
  });
},);

describeOrSkip("buildCacheControl", () => {
  test("returns immutable long cache for hashed asset names", () => {
    expect(buildCacheControl("/public/assets/alpine-init-3c4f5a2b.js", 60,),).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  test("returns public max-age for plain asset names", () => {
    expect(buildCacheControl("/public/assets/alpine-init.js", 60,),).toBe("public, max-age=60",);
  });

  test("returns no-store when maxAge is zero", () => {
    expect(buildCacheControl("/public/assets/alpine-init.js", 0,),).toBe("no-store",);
  });
},);
