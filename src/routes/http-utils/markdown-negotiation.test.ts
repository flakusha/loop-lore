// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/http-utils/markdown-negotiation.test.ts — Accept-driven
// markdown negotiation matrix (PLAN-markdown-negotiation-p4p5 rules 1–4).

import { describe, expect, test, } from "bun:test";

import { htmlResponse, markdownResponse, wantsHtml, wantsJson, wantsMarkdown, weakEtag, } from "./markdown-negotiation";

function req(accept?: string,): Request {
  return new Request("https://localhost/api/blog/posts/1", {
    headers: accept === undefined ? {} : { Accept: accept, },
  },);
}

describe("wantsMarkdown — explicit format beats Accept", () => {
  test("?format=md wins over an application/json Accept", () => {
    expect(wantsMarkdown(req("application/json",), "md",),).toBe(true,);
    expect(wantsMarkdown(req("application/json",), "markdown",),).toBe(true,);
  });

  test("?format=json wins over a text/markdown Accept", () => {
    expect(wantsMarkdown(req("text/markdown",), "json",),).toBe(false,);
  });

  test("empty explicit format falls through to Accept", () => {
    expect(wantsMarkdown(req("text/markdown",), "",),).toBe(true,);
    expect(wantsMarkdown(req("text/markdown",), null,),).toBe(true,);
  });
});

describe("wantsMarkdown — Accept negotiation", () => {
  test("explicit markdown ranges trigger", () => {
    expect(wantsMarkdown(req("text/markdown",),),).toBe(true,);
    expect(wantsMarkdown(req("application/markdown",),),).toBe(true,);
    expect(wantsMarkdown(req("*" + "/markdown",),),).toBe(true,);
    expect(wantsMarkdown(req("TEXT/MARKDOWN",),),).toBe(true,);
  });

  test("wildcards and absent Accept never trigger (curl/browser defaults stay JSON)", () => {
    expect(wantsMarkdown(req("*" + "/*",),),).toBe(false,);
    expect(wantsMarkdown(req("text/*",),),).toBe(false,);
    expect(wantsMarkdown(req(),),).toBe(false,);
    expect(wantsMarkdown(req("application/json",),),).toBe(false,);
  });

  test("q=0 excludes; q comparison against JSON, tie goes to markdown", () => {
    expect(wantsMarkdown(req("text/markdown;q=0",),),).toBe(false,);
    expect(wantsMarkdown(req("text/markdown;q=0.5, application/json;q=0.9",),),).toBe(false,);
    expect(wantsMarkdown(req("text/markdown;q=0.9, application/json;q=0.5",),),).toBe(true,);
    expect(wantsMarkdown(req("text/markdown, application/json",),),).toBe(true,);
    expect(wantsMarkdown(req("text/markdown;q=0, */markdown;q=1",),),).toBe(false,);
  });
});

describe("wantsJson — explicit JSON selection for markdown-default exports", () => {
  test("explicit application/json beats markdown ranges", () => {
    expect(wantsJson(req("application/json",),),).toBe(true,);
    expect(wantsJson(req("application/json;q=0.9, text/markdown;q=0.5",),),).toBe(true,);
    expect(wantsJson(req("application/*",),),).toBe(true,);
  });

  test("wildcard/absent/tie/losing JSON keeps the markdown default", () => {
    expect(wantsJson(req("*" + "/*",),),).toBe(false,);
    expect(wantsJson(req(),),).toBe(false,);
    expect(wantsJson(req("application/json, text/markdown",),),).toBe(false,);
    expect(wantsJson(req("application/json;q=0.5, text/markdown;q=0.9",),),).toBe(false,);
    expect(wantsJson(req("application/json;q=0",),),).toBe(false,);
  });
});

describe("wantsHtml — explicit HTML selection", () => {
  test("explicit format beats Accept", () => {
    expect(wantsHtml(req("text/markdown",), "html",),).toBe(true,);
    expect(wantsHtml(req("text/html",), "markdown",),).toBe(false,);
  });

  test("explicit text/html range wins only when it beats markdown", () => {
    expect(wantsHtml(req("text/html",),),).toBe(true,);
    expect(wantsHtml(req("text/html;q=0.9, text/markdown;q=0.5",),),).toBe(true,);
    expect(wantsHtml(req("text/html, text/markdown",),),).toBe(false,);
    expect(wantsHtml(req("text/html;q=0.5, text/markdown;q=0.9",),),).toBe(false,);
    expect(wantsHtml(req("text/html;q=0",),),).toBe(false,);
    expect(wantsHtml(req("*" + "/*",),),).toBe(false,);
    expect(wantsHtml(req(),),).toBe(false,);
  });
});

describe("markdownResponse", () => {
  test("carries RFC 7763 content type and Vary: Accept", async () => {
    const res = markdownResponse("# Title\n\nbody",);

    expect(res.headers.get("Content-Type",),).toBe("text/markdown; charset=utf-8",);
    expect(res.headers.get("Vary",),).toBe("Accept",);
    expect(await res.text(),).toBe("# Title\n\nbody",);
  });

  test("filename becomes a sanitized attachment disposition", () => {
    const res = markdownResponse("x", { filename: 'post"-1.md', },);

    expect(res.headers.get("Content-Disposition",),).toBe('attachment; filename="post-1.md"',);
  });
});

describe("htmlResponse", () => {
  test("carries text/html content type, Vary: Accept, sanitized filename", () => {
    const res = htmlResponse("<p>hi</p>", { filename: "chat.html", },);

    expect(res.headers.get("Content-Type",),).toBe("text/html; charset=utf-8",);
    expect(res.headers.get("Vary",),).toBe("Accept",);
    expect(res.headers.get("Content-Disposition",),).toContain("chat.html",);
  });
});

describe("weakEtag + conditional markdown responses", () => {
  test("stable per body, distinct across bodies", () => {
    expect(weakEtag("same",),).toBe(weakEtag("same",),);
    expect(weakEtag("same",),).not.toBe(weakEtag("different",),);
    expect(weakEtag("same",),).toMatch(/^W\/"[0-9a-f]{32}"$/,);
  });

  test("matching If-None-Match yields 304 empty; mismatch yields 200 body", async () => {
    const first = markdownResponse("# Title",);

    expect(first.status,).toBe(200,);
    const etag = first.headers.get("ETag",);

    expect(etag,).not.toBeNull();

    const match = markdownResponse("# Title", {
      request: new Request("http://localhost/x", { headers: { "If-None-Match": etag ?? "", }, },),
    },);

    expect(match.status,).toBe(304,);
    expect(await match.text(),).toBe("",);

    const stale = markdownResponse("# Title", {
      request: new Request("http://localhost/x", { headers: { "If-None-Match": 'W/"deadbeef"', }, },),
    },);

    expect(stale.status,).toBe(200,);
    expect(await stale.text(),).toBe("# Title",);
  });
});
