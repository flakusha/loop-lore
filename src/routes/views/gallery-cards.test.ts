// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { escapeHtml, } from "./escape-html";
import { buildGalleryNextPageUrl, } from "./gallery";
import {
  renderGalleryFacetsOob,
  renderGalleryLoadMore,
} from "./gallery-cards";
import type { GalleryFacets, } from "./view-models/gallery-grid";

describe("renderGalleryFacetsOob", () => {
  test("targets the .filter-facets element via innerHTML out-of-band swap", () => {
    const facets: GalleryFacets = { types: { image: 2, }, tags: {}, };
    const html = renderGalleryFacetsOob(facets,);

    expect(html,).toContain(`<div hx-swap-oob="innerHTML:.filter-facets">`,);
    expect(html.endsWith(`</div>`,),).toBe(true,);
  });

  test("emits an empty wrapper when there are no facets", () => {
    const html = renderGalleryFacetsOob({ types: {}, tags: {}, },);

    expect(html,).toBe(`<div hx-swap-oob="innerHTML:.filter-facets"></div>`,);
  });

  test("emits type chips with data-facet-type and counts", () => {
    const html = renderGalleryFacetsOob(
      { types: { image: 3, audio: 1, }, tags: {}, },
    );

    expect(html,).toContain(`<span class="tag" data-facet-type="audio" data-facet-count="1">audio (1)</span>`,);
    expect(html,).toContain(`<span class="tag" data-facet-type="image" data-facet-count="3">image (3)</span>`,);
    expect(html.indexOf("audio",),).toBeLessThan(html.indexOf("image",),);
  });

  test("emits tag chips with data-facet-tag", () => {
    const html = renderGalleryFacetsOob(
      { types: {}, tags: { landscape: 2, }, },
    );

    expect(html,).toContain(`<span class="tag" data-facet-tag="landscape" data-facet-count="2">landscape (2)</span>`,);
  });

  test("escapes facet names in both the attribute and the label", () => {
    const html = renderGalleryFacetsOob(
      { types: {}, tags: { '<b>evil&"x"': 1, }, },
    );

    expect(html,).toContain(
      `data-facet-tag="&lt;b&gt;evil&amp;&quot;x&quot;" data-facet-count="1">&lt;b&gt;evil&amp;&quot;x&quot; (1)</span>`,
    );

    expect(html,).not.toContain("<b>",);
  });
});

describe("renderGalleryLoadMore", () => {
  test("emits the control with the next-page URL when hasMore is true", () => {
    const url = buildGalleryNextPageUrl("/dynamic/gallery/grid", new URLSearchParams("type=image",), 2,);
    const html = renderGalleryLoadMore({ hasMore: true, }, url,);

    expect(html,).toContain(`data-testid="load-more"`,);
    expect(html,).toContain(`data-load-more-url="${escapeHtml(url,)}"`,);
    expect(html,).toContain(`data-load-more-target="#asset-grid"`,);
    expect(html,).toContain(`data-has-more="true"`,);
    expect(html,).not.toContain("hx-swap-oob",);
  });

  test("emits nothing when hasMore is false and this is not an append response", () => {
    expect(renderGalleryLoadMore({ hasMore: false, }, "/x?page=2&append=1",),).toBe("",);
    expect(renderGalleryLoadMore({}, "/x?page=2&append=1",),).toBe("",);
  });

  test("emits an OOB removal when hasMore is false on an append response", () => {
    const html = renderGalleryLoadMore({ hasMore: false, }, "/x?page=2&append=1", { append: true, },);

    expect(html,).toBe(`<div hx-swap-oob="outerHTML:.load-more"></div>`,);
  });

  test("marks the control as an OOB replacement of the old control on append", () => {
    const html = renderGalleryLoadMore({ hasMore: true, }, "/x?page=2&append=1", { append: true, },);

    expect(html,).toContain(`hx-swap-oob="outerHTML:.load-more"`,);
    expect(html,).toContain(`data-testid="load-more"`,);
  });

  test("escapes the embedded next-page URL", () => {
    const raw = "/dynamic/gallery/search?q=a b&tag=c&d=e&page=2&append=1";
    const html = renderGalleryLoadMore({ hasMore: true, }, raw,);

    expect(html,).toContain(`data-load-more-url="${escapeHtml(raw,)}"`,);
    expect(html,).not.toContain(`data-load-more-url="${raw}"`,);
  });

  test("the embedded URL equals the buildGalleryNextPageUrl output for the same inputs", () => {
    const params = new URLSearchParams("sort=name&type=audio",);
    const url = buildGalleryNextPageUrl("/dynamic/gallery/search", params, 3,);
    const html = renderGalleryLoadMore({ hasMore: true, }, url,);

    expect(url,).toBe("/dynamic/gallery/search?sort=name&type=audio&page=3&append=1",);
    expect(html,).toContain(`data-load-more-url="${escapeHtml(url,)}"`,);
  });
});
