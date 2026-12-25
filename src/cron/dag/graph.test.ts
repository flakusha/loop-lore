// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { reaches, } from "./graph";

/** Build a linear chain of `size` nodes: n0 → n1 → … → n(size-1). */
function chain(size: number,): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  for (let i = 0; i < size; i++) {
    edges.set(`n${i}`, i === size - 1 ? new Set() : new Set([`n${i + 1}`,],),);
  }

  return edges;
}

describe("reaches", () => {
  it("treats a node as reaching itself, even with no edges", () => {
    expect(reaches(new Map(), "A", "A",),).toBe(true,);
    expect(reaches(new Map<string, Set<string>>([["A", new Set(["B",],),],],), "A", "A",),).toBe(true,);
  });

  it("terminates on a diamond graph via the visited set", () => {
    const edges = new Map<string, Set<string>>([
      ["A", new Set(["B", "C",],),],
      ["B", new Set(["D", "A",],),],
      ["C", new Set(["D", "B",],),],
      ["D", new Set(["A",],),],
    ],);

    expect(reaches(edges, "A", "D",),).toBe(true,);
    expect(reaches(edges, "A", "Z",),).toBe(false,);
  });

  it("returns false for a disconnected target", () => {
    const edges = new Map<string, Set<string>>([
      ["A", new Set(["B",],),],
      ["B", new Set(),],
      ["X", new Set(["Y",],),],
    ],);

    expect(reaches(edges, "A", "X",),).toBe(false,);
  });

  it("walks exactly 10_000 nodes without throwing", () => {
    expect(reaches(chain(10_000,), "n0", "missing",),).toBe(false,);
  });

  it("throws on a corrupt graph exceeding 10_000 probed nodes", () => {
    expect(() => reaches(chain(10_001,), "n0", "missing",))
      .toThrow(/DAG reachability probe exceeded 10000 nodes from "n0"; graph is corrupt/,);
  });
});
