// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset picker state: URL seeding, overlay bookkeeping and the selection
 * contract (accept filter → onSelect → close).
 */
import { afterEach, beforeEach, expect, test, } from "bun:test";
import { assetPicker, buildAssetPickerSearchUrl, openAssetPicker, } from "./asset-picker";

interface AjaxCall {
  method: string;
  url: string;
  target?: string;
}

const host = globalThis as unknown as Record<string, unknown>;
const originals: Record<string, unknown> = {
  document: host.document,
  htmx: host.htmx,
  Alpine: host.Alpine,
  HTMLElement: host.HTMLElement,
  requestAnimationFrame: host.requestAnimationFrame,
};

let ajaxCalls: AjaxCall[];
let focused: string[];
let filterAttrs: Record<string, string>;
let doc: {
  activeElement: null;
  contains: () => boolean;
  body: { style: { overflow: string } };
  querySelector: (selector: string,) => unknown;
};

beforeEach(() => {
  ajaxCalls = [];
  focused = [];
  filterAttrs = {};
  host.HTMLElement = class {};
  host.requestAnimationFrame = (callback: () => void,) => callback();
  host.htmx = {
    ajax: (method: string, url: string, opts?: { target?: string },) => {
      ajaxCalls.push({ method, url, target: opts?.target, },);
    },
  };

  doc = {
    activeElement: null,
    contains: () => true,
    body: { style: { overflow: "", }, },
    querySelector: (selector: string,) => {
      if (selector === "#asset-picker-modal") {
        return { querySelector: () => ({ focus: () => focused.push("first",), }), };
      }

      if (selector === "#asset-picker-filter") {
        return {
          setAttribute: (name: string, value: string,) => {
            filterAttrs[name] = value;
          },
        };
      }

      return null;
    },
  };

  host.document = doc;
  host.Alpine = { $data: () => ({ open: () => {}, }), };
},);

afterEach(() => {
  for (const [key, value,] of Object.entries(originals,)) { host[key] = value; }
},);

test("buildAssetPickerSearchUrl seeds select mode and filters", () => {
  expect(buildAssetPickerSearchUrl({ accept: "image", },),).toBe("/dynamic/gallery/search?select=1&type=image",);
  expect(buildAssetPickerSearchUrl({ accept: "all", entityType: "actor", entityId: "a1", },),).toBe(
    "/dynamic/gallery/search?select=1&entityType=actor&entityId=a1",
  );
});

test("open locks the page, titles the modal and loads the grid", () => {
  const state = assetPicker();
  state.open({ accept: "image", title: "Pick an asset", entityType: "actor", entityId: "a1", onSelect: () => {}, },);

  expect(state.isOpen,).toBe(true,);
  expect(state.title,).toBe("Pick an asset",);
  expect(doc.body.style.overflow,).toBe("hidden",);
  // The filter bar is seeded with the same scope, so its next search merges
  // select/type/entity instead of dropping them.
  expect(filterAttrs["data-search-url"],).toBe(
    "/dynamic/gallery/search?select=1&type=image&entityType=actor&entityId=a1",
  );

  expect(ajaxCalls,).toEqual([
    {
      method: "GET",
      url: "/dynamic/gallery/search?select=1&type=image&entityType=actor&entityId=a1",
      target: "#asset-picker-grid",
    },
  ],);

  expect(focused,).toEqual(["first",],);

  state.close();
  expect(state.isOpen,).toBe(false,);
  expect(doc.body.style.overflow,).toBe("",);
});

test("select filters by accept, hands the asset to onSelect, then closes", () => {
  const state = assetPicker();
  const picked: { id: string; tags: string[] }[] = [];
  state.open({ accept: "image", onSelect: (asset,) => picked.push({ id: asset.id, tags: asset.tags, },), },);

  state.select({ id: "wrong", filename: "a.mp3", assetType: "audio", },);
  expect(picked,).toEqual([],);

  state.select({ id: "ok", filename: "b.png", assetType: "image", thumbUrl: "/t", tagsJson: `["cozy"]`, },);
  expect(picked,).toEqual([{ id: "ok", tags: ["cozy",], },],);
  expect(state.isOpen,).toBe(false,);

  // Malformed dataset degrades to no tags instead of throwing.
  const reopened = assetPicker();
  reopened.open({ accept: "image", onSelect: (asset,) => picked.push({ id: asset.id, tags: asset.tags, },), },);
  reopened.select({ id: "bad", filename: "c.png", assetType: "image", tagsJson: "not json", },);
  expect(picked.at(-1,),).toEqual({ id: "bad", tags: [], },);
});

test("openAssetPicker hands the options to the mounted modal state", () => {
  let received: unknown = null;
  host.Alpine = {
    $data: () => ({
      open: (options: unknown,) => {
        received = options;
      },
    }),
  };

  const options = { accept: "image" as const, onSelect: () => {}, };

  openAssetPicker(options,);

  expect(received,).toBe(options,);
});
