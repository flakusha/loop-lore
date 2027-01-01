// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for link normalization and subgraph boundary
 * pin filtering (pure, no DB, no network, no fs).
 */
import { describe, expect, it, } from "bun:test";
import { indexLinks, normalizeLink, pinOrigins, pinTargets, } from "./links";
import { ConverterError, } from "./types";
import type { SubgraphBoundaryPin, UiLink, } from "./types";

/** Run `fn` and return the ConverterError it throws. */
function converterErrorOf(fn: () => unknown,): ConverterError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConverterError) { return error; }
    throw error;
  }

  throw new Error("expected a ConverterError",);
}

describe("normalizeLink", () => {
  it("normalizes tuple links, stringifying numeric node ids", () => {
    expect(normalizeLink([7, 10, 2, 20, 3, "IMAGE",],),).toEqual({
      id: 7,
      originId: "10",
      originSlot: 2,
      targetId: "20",
      targetSlot: 3,
      type: "IMAGE",
    },);
  });

  it("keeps string node ids opaque", () => {
    expect(normalizeLink([8, "node-origin", 0, "node-target", 1, "LATENT",],),).toEqual({
      id: 8,
      originId: "node-origin",
      originSlot: 0,
      targetId: "node-target",
      targetSlot: 1,
      type: "LATENT",
    },);
  });

  it("normalizes object links, stringifying numeric node ids", () => {
    expect(
      normalizeLink({
        id: 12,
        origin_id: "node-a",
        origin_slot: 1,
        target_id: 5,
        target_slot: 4,
        type: "MASK",
      },),
    ).toEqual({
      id: 12,
      originId: "node-a",
      originSlot: 1,
      targetId: "5",
      targetSlot: 4,
      type: "MASK",
    },);
  });

  it("throws ConverterError with a malformed-link failure for invalid tuples", () => {
    for (
      const link of [
        ["1", 2, 0, 3, 0, "IMAGE",],
        [1, 2, "0", 3, 0, "IMAGE",],
        [1, 2, 0, 3, null, "IMAGE",],
      ]
    ) {
      const error = converterErrorOf(() => normalizeLink(link as unknown as UiLink,));
      expect(error.name,).toBe("ConverterError",);
      expect(error.failure,).toEqual({ kind: "malformed-link", detail: JSON.stringify(link,), },);
    }
  });

  it("throws ConverterError with a malformed-link failure for invalid objects", () => {
    for (
      const link of [
        { id: "1", origin_id: 2, origin_slot: 0, target_id: 3, target_slot: 0, type: "IMAGE", },
        { id: 1, origin_id: 2, target_id: 3, target_slot: 0, type: "IMAGE", },
        { id: 1, origin_id: 2, origin_slot: "0", target_id: 3, target_slot: 0, type: "IMAGE", },
        { id: 1, origin_id: 2, origin_slot: 0, target_id: 3, target_slot: null, type: "IMAGE", },
      ]
    ) {
      const error = converterErrorOf(() => normalizeLink(link as unknown as UiLink,));
      expect(error.name,).toBe("ConverterError",);
      expect(error.failure,).toEqual({ kind: "malformed-link", detail: JSON.stringify(link,), },);
    }
  });
});

describe("indexLinks", () => {
  it("returns an empty map for empty or missing lists", () => {
    expect(indexLinks([],).size,).toBe(0,);
    expect(indexLinks(null as unknown as readonly UiLink[],).size,).toBe(0,);
  });

  it("keys normalized links by id", () => {
    const indexed = indexLinks([
      [3, "inputNode", 0, "n1", 0, "IMAGE",],
      { id: 9, origin_id: "n2", origin_slot: 1, target_id: "outputNode", target_slot: 2, type: "LATENT", },
    ],);

    expect(indexed.size,).toBe(2,);
    expect(indexed.get(3,),).toEqual({
      id: 3,
      originId: "inputNode",
      originSlot: 0,
      targetId: "n1",
      targetSlot: 0,
      type: "IMAGE",
    },);

    expect(indexed.get(9,),).toEqual({
      id: 9,
      originId: "n2",
      originSlot: 1,
      targetId: "outputNode",
      targetSlot: 2,
      type: "LATENT",
    },);

    expect(indexed.get(4,),).toBeUndefined();
  });

  it("propagates ConverterError for a malformed link", () => {
    const error = converterErrorOf(() =>
      indexLinks([[1, 2, 0, 3, 0, "IMAGE",], ["bad", 2, 0, 3, 0, "IMAGE",],] as unknown as UiLink[],)
    );

    expect(error.failure.kind,).toBe("malformed-link",);
  });
});

describe("pinTargets", () => {
  const innerLinks = indexLinks([
    [1, "inputNode", 0, "node-a", 0, "IMAGE",],
    [2, "node-b", 0, "inputNode", 1, "IMAGE",],
    [3, "inputNode", 1, "node-c", 0, "IMAGE",],
  ],);

  it("returns links originating at the input node and skips missing link ids", () => {
    const pin: SubgraphBoundaryPin = { name: "image", linkIds: [1, 2, 3, 99,], };

    expect(pinTargets(pin, innerLinks, "inputNode",),).toEqual([
      { id: 1, originId: "inputNode", originSlot: 0, targetId: "node-a", targetSlot: 0, type: "IMAGE", },
      { id: 3, originId: "inputNode", originSlot: 1, targetId: "node-c", targetSlot: 0, type: "IMAGE", },
    ],);
  });

  it("preserves the pin's linkIds order", () => {
    const pin: SubgraphBoundaryPin = { name: "image", linkIds: [3, 1,], };

    expect(pinTargets(pin, innerLinks, "inputNode",).map((link,) => link.id),).toEqual([3, 1,],);
  });

  it("returns empty when the pin has no linkIds or none match", () => {
    expect(pinTargets({ name: "image", }, innerLinks, "inputNode",),).toEqual([],);
    expect(pinTargets({ name: "image", linkIds: [], }, innerLinks, "inputNode",),).toEqual([],);
    expect(pinTargets({ name: "image", linkIds: [2,], }, innerLinks, "inputNode",),).toEqual([],);
  });
});

describe("pinOrigins", () => {
  const innerLinks = indexLinks([
    [4, "node-d", 0, "outputNode", 0, "IMAGE",],
    [5, "outputNode", 0, "node-e", 0, "IMAGE",],
    [6, "node-f", 1, "outputNode", 1, "LATENT",],
  ],);

  it("returns links targeting the output node and skips missing link ids", () => {
    const pin: SubgraphBoundaryPin = { name: "image", linkIds: [4, 5, 6, 77,], };

    expect(pinOrigins(pin, innerLinks, "outputNode",),).toEqual([
      { id: 4, originId: "node-d", originSlot: 0, targetId: "outputNode", targetSlot: 0, type: "IMAGE", },
      { id: 6, originId: "node-f", originSlot: 1, targetId: "outputNode", targetSlot: 1, type: "LATENT", },
    ],);
  });

  it("preserves the pin's linkIds order", () => {
    const pin: SubgraphBoundaryPin = { name: "image", linkIds: [6, 4,], };

    expect(pinOrigins(pin, innerLinks, "outputNode",).map((link,) => link.id),).toEqual([6, 4,],);
  });

  it("returns empty when the pin has no linkIds or none match", () => {
    expect(pinOrigins({ name: "image", }, innerLinks, "outputNode",),).toEqual([],);
    expect(pinOrigins({ name: "image", linkIds: [], }, innerLinks, "outputNode",),).toEqual([],);
    expect(pinOrigins({ name: "image", linkIds: [5,], }, innerLinks, "outputNode",),).toEqual([],);
  });
});
