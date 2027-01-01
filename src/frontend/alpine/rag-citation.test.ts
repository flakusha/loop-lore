// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  contextPreview,
  createRagCitationState,
  formatCitation,
  highlightSegments,
  sourceHref,
} from "./rag-citation";
import type { RagChunkHit, } from "./types-rag";

const hit = (over: Partial<RagChunkHit> = {},): RagChunkHit => ({
  chunkId: "c1",
  documentId: "d1",
  sourceKind: "manual",
  sourceId: "w1:notes",
  title: "Notes",
  content: "the tide gate opens at dawn",
  score: 0.9,
  chunkIndex: 0,
  ...over,
});

describe("formatCitation", () => {
  test("formats position, title, and source with fallbacks", () => {
    expect(formatCitation(hit(), 0,),).toBe("[1] Notes — manual/w1:notes",);
    expect(formatCitation(hit({ title: undefined, sourceId: "doc-source", },), 2,),).toBe(
      "[3] doc-source — manual/doc-source",
    );

    expect(
      formatCitation(
        hit({ title: undefined, sourceId: "", documentId: "doc-7", chunkIndex: 4, },),
        0,
      ),
    ).toBe("[1] doc-7 — manual",);

    expect(
      formatCitation(
        hit({ title: undefined, sourceId: "", documentId: "", sourceKind: "", chunkIndex: 3, },),
        -1,
      ),
    ).toBe("[1] chunk 3",);
  });
});

describe("highlightSegments", () => {
  test("escapes regex metacharacters and matches literally", () => {
    const segments = highlightSegments("a.*b and aXYb", ".*",);
    expect(segments.map((seg,) => seg.text).join("",),).toBe("a.*b and aXYb",);
    expect(segments.filter((seg,) => seg.hit).map((seg,) => seg.text),).toEqual([".*",],);
  });

  test("is case-insensitive and merges adjacent spans", () => {
    const segments = highlightSegments("catcat CAT", "cat",);
    expect(segments.map((seg,) => seg.text).join("",),).toBe("catcat CAT",);
    expect(segments,).toEqual([
      { text: "catcat", hit: true, },
      { text: " ", hit: false, },
      { text: "CAT", hit: true, },
    ],);
  });

  test("preserves untrusted markup as plain text", () => {
    const segments = highlightSegments("<script>alert('x')</script>", "ALERT",);
    expect(segments.map((seg,) => seg.text).join("",),).toBe("<script>alert('x')</script>",);
    expect(segments.filter((seg,) => seg.hit).map((seg,) => seg.text),).toEqual(["alert",],);
  });

  test("handles empty inputs without tokens", () => {
    expect(highlightSegments("", "foo",),).toEqual([],);
    expect(highlightSegments("plain text", "",),).toEqual([{ text: "plain text", hit: false, },],);
  });
});

describe("contextPreview", () => {
  test("returns short content unchanged", () => {
    expect(contextPreview("short content", "content", 50,),).toBe("short content",);
  });

  test("centers the window around the first match with ellipses", () => {
    const content = `${"prefix ".repeat(30,)}needle${" suffix".repeat(30,)}`;
    const preview = contextPreview(content, "needle", 80,);
    expect(preview,).toContain("needle",);
    expect(preview.startsWith("…",),).toBe(true,);
    expect(preview.endsWith("…",),).toBe(true,);
    expect(preview.length,).toBeLessThanOrEqual(82,);
  });

  test("falls back to the start when there is no match", () => {
    const content = "abcdefghij".repeat(20,);
    const preview = contextPreview(content, "zzz", 30,);
    expect(preview.startsWith("abcdefghij",),).toBe(true,);
    expect(preview.endsWith("…",),).toBe(true,);
    expect(preview.length,).toBeLessThanOrEqual(32,);
  });
});

describe("sourceHref", () => {
  test("allows http(s) and root-relative paths", () => {
    expect(sourceHref("https://example.com/a?b=1",),).toBe("https://example.com/a?b=1",);
    expect(sourceHref("http://localhost:3000/x",),).toBe("http://localhost:3000/x",);
    expect(sourceHref("/docs/1",),).toBe("/docs/1",);
    expect(sourceHref("  /docs/1  ",),).toBe("/docs/1",);
    expect(sourceHref("HTTPS://Example.com",),).toBe("HTTPS://Example.com",);
  });

  test("rejects unsafe or malformed URLs", () => {
    expect(sourceHref(undefined,),).toBeNull();
    expect(sourceHref(null,),).toBeNull();
    expect(sourceHref("",),).toBeNull();
    expect(sourceHref("//evil.example/x",),).toBeNull();
    expect(sourceHref("javascript:alert(1)",),).toBeNull();
    expect(sourceHref("data:text/html,<b>x</b>",),).toBeNull();
    expect(sourceHref("ftp://example.com/x",),).toBeNull();
    expect(sourceHref("docs/1",),).toBeNull();
    expect(sourceHref("https://",),).toBeNull();
    expect(sourceHref("/bad\npath",),).toBeNull();
    expect(sourceHref("/bad\\path",),).toBeNull();
  });
});

describe("createRagCitationState", () => {
  test("previews, expands, highlights, and links hits", () => {
    const content = `${"x".repeat(300,)}needle${"y".repeat(300,)}`;
    const state = createRagCitationState();
    const h = hit({
      content,
      sourceUri: "https://example.com/doc",
    },);

    expect(state.citationLabel(h, 0,),).toBe("[1] Notes — manual/w1:notes",);
    expect(state.citationExpandable(h, "needle",),).toBe(true,);
    expect(state.citationExpanded("c1",),).toBe(false,);

    const previewSegments = state.citationSegments(h, "needle",);
    expect(previewSegments.map((seg,) => seg.text).join("",),).toBe(contextPreview(content, "needle",),);
    expect(previewSegments.some((seg,) => seg.hit),).toBe(true,);

    state.citationToggle("c1",);
    expect(state.citationExpanded("c1",),).toBe(true,);
    const fullSegments = state.citationSegments(h, "needle",);
    expect(fullSegments.map((seg,) => seg.text).join("",),).toBe(content,);
    expect(fullSegments.some((seg,) => seg.hit),).toBe(true,);

    state.citationToggle("c1",);
    expect(state.citationExpanded("c1",),).toBe(false,);
    expect(state.citationHref(h,),).toBe("https://example.com/doc",);
    expect(state.citationSourceLabel(h,),).toBe("manual/w1:notes",);
  });

  test("hides unsafe links and falls back to a generic source label", () => {
    const state = createRagCitationState();
    expect(state.citationHref(hit({ sourceUri: "javascript:alert(1)", },),),).toBeNull();
    expect(
      state.citationSourceLabel(hit({ sourceKind: " ", sourceId: "", },),),
    ).toBe("Source",);
  });
});
